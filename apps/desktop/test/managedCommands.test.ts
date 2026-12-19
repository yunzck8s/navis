import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import { ManagedToolRequestSchema, type CoworkSession } from "@navis/ipc-contract";
import {
  ManagedCommands,
  type ManagedHost,
  readDiagnosticSnapshot,
} from "../src/main/managedCommands.js";
import { exaAddress, publicSearchAddress } from "../src/main/managedSearch.js";
import { guests } from "../src/shared/managedGuests.js";
import { managedMcpReadiness } from "../src/main/managedMcp.js";
import { expandMacSystemPath } from "../src/main/macSystemPath.js";
import { evaluateJob } from "../src/workers/managedToolWorker.js";

const fixture = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  result: {
    content: [
      { type: "text", text: "Title: 公共页面\nURL: https://example.org/docs\nText: Example" },
    ],
  },
});
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  vi.useRealTimers();
});
function setup() {
  const session = { id: "managed", activeLeafId: "a", executionMode: "local" } as CoworkSession;
  const search = vi.fn(async (_query: string, _signal: AbortSignal) => fixture);
  const broker = new ManagedCommands(() => session, search);
  const host: ManagedHost = {
    current: () => true,
    confirm: vi.fn(async () => true),
    choose: async () => undefined,
    execute: vi.fn(async (job) => evaluateJob(job)),
  };
  const cmd = {
    action: "search" as const,
    commandId: randomUUID(),
    sessionId: session.id,
    query: "public docs",
  };
  return { session, search, broker, host, cmd };
}
function folder() {
  const root = fs.mkdtempSync(path.join(tmpdir(), "navis 只读 "));
  roots.push(root);
  return root;
}
it("authorizes one search and sends only the public string to a single provider", async () => {
  const { cmd, host, broker, search } = setup();
  const result = await broker.handle(cmd, host);
  expect(result.text).toContain("https://example.org/docs");
  expect(host.confirm).toHaveBeenCalledWith(cmd.query, expect.any(AbortSignal));
  expect(search).toHaveBeenCalledWith(cmd.query, expect.any(AbortSignal));
  expect(host.execute).toHaveBeenCalledWith(
    { action: "search", query: cmd.query, response: fixture },
    cmd.commandId,
    expect.any(AbortSignal),
  );
  expect(search.mock.calls[0][1].aborted).toBe(true);
  await expect(broker.handle(cmd, host)).rejects.toThrow(/重复/);
  expect(search).toHaveBeenCalledTimes(1);
});
it("refuses model-provided paths, endpoints, arbitrary options, credentials, stale authority and VM calls", async () => {
  const { cmd, host, broker, search, session } = setup();
  for (const field of [
    "url",
    "filename",
    "path",
    "signal",
    "command",
    "includeContent",
    "profileId",
    "provider",
    "source",
  ]) {
    expect(ManagedToolRequestSchema.safeParse({ ...cmd, [field]: "unsafe" }).success).toBe(false);
    expect(
      ManagedToolRequestSchema.safeParse({
        action: "diagnose",
        commandId: cmd.commandId,
        sessionId: session.id,
        [field]: "unsafe",
      }).success,
    ).toBe(false);
  }
  for (const query of [
    "private.local",
    "http://example.org",
    "127.0.0.1",
    "密码 abc",
    "Authorization: Bearer test",
    "x@work",
    "a".repeat(300),
  ]) {
    await expect(broker.handle({ ...cmd, commandId: randomUUID(), query }, host)).rejects.toThrow();
  }
  session.executionMode = "vm";
  await expect(broker.handle(cmd, host)).rejects.toThrow();
  session.executionMode = "local";
  session.readOnlySession = true;
  await expect(broker.handle({ ...cmd, commandId: randomUUID() }, host)).rejects.toThrow();
  expect(host.confirm).not.toHaveBeenCalled();
  session.readOnlySession = false;
  host.confirm = async () => false;
  expect(await broker.handle({ ...cmd, commandId: randomUUID() }, host)).toEqual({
    cancelled: true,
  });
  host.confirm = async () => {
    session.activeLeafId = "b";
    return true;
  };
  await expect(broker.handle({ ...cmd, commandId: randomUUID() }, host)).rejects.toThrow();
  expect(search).not.toHaveBeenCalled();
});
it("cancels only matching work and discards a response that arrives after revocation", async () => {
  const { session, cmd, host, broker, search } = setup();
  let complete!: (s: string) => void;
  search.mockImplementationOnce(
    () =>
      new Promise<string>((r) => {
        complete = r;
      }),
  );
  const started = broker.handle(cmd, host);
  await vi.waitFor(() => expect(search).toHaveBeenCalled());
  const cancel = { action: "cancel" as const, commandId: cmd.commandId, sessionId: session.id };
  await expect(broker.handle({ ...cancel, sessionId: "sibling" }, host)).rejects.toThrow();
  await expect(broker.handle({ ...cmd, commandId: randomUUID() }, host)).rejects.toThrow();
  expect(search.mock.calls[0][1].aborted).toBe(false);
  expect(await broker.handle(cancel, host)).toEqual({ cancelled: true });
  expect(search.mock.calls[0][1].aborted).toBe(true);
  complete(fixture);
  expect(await started).toEqual({ cancelled: true });
  expect(host.execute).not.toHaveBeenCalled();
  expect(broker.busy).toBe(false);
});
it("rejects changed guest bytes before authorization", async () => {
  const { cmd, host, broker, search } = setup();
  const saved = guests.search.code;
  try {
    Object.assign(guests.search, { code: saved + ";throw 1" });
    expect(managedMcpReadiness()[0].available).toBe(false);
    await expect(broker.handle(cmd, host)).rejects.toThrow(/完整性/);
    expect(host.confirm).not.toHaveBeenCalled();
    expect(broker.busy).toBe(false);
    expect(search).not.toHaveBeenCalled();
  } finally {
    Object.assign(guests.search, { code: saved });
  }
});
it("ends stale requests when the session closes or a new branch becomes active", async () => {
  for (const leaf of [undefined, "other"]) {
    const { cmd, host, broker, search } = setup();
    host.confirm = async () => {
      broker.revoke(cmd.sessionId, leaf);
      return true;
    };
    await expect(broker.handle(cmd, host)).resolves.toEqual({ cancelled: true });
    expect(search).not.toHaveBeenCalled();
  }
});
it("allows only public addresses or a single synthetic system resolution of the fixed provider", () => {
  for (const ip of [
    "127.1.2.3",
    "::1",
    "10.1.2.3",
    "100.64.0.1",
    "169.254.169.254",
    "192.168.0.1",
    "0.0.0.0",
    "fe80::1",
    "172.18.1.1",
    "198.51.100.2",
  ]) {
    expect(() => exaAddress([ip])).toThrow();
    expect(() => exaAddress(["1.1.1.1", ip])).toThrow();
  }
  expect(() => publicSearchAddress(["198.18.0.1"])).toThrow();
  expect(exaAddress(["198.18.0.1"])).toBe("198.18.0.1");
  expect(exaAddress(["1.1.1.1"])).toBe("1.1.1.1");
});
it("passes a single snapshot to pi-lens and an in-memory TypeScript service without project execution", async () => {
  const { broker, host, session, search } = setup();
  const root = folder();
  const marker = path.join(root, "must-not-run");
  const source = path.join(root, "private-name.ts");
  const code = [
    "// TODO: private-source",
    "// password = 'private-source'",
    "const opts = {origin:'*'}",
    "const value: number = 'private-source';",
    "import './private-other';",
    "require('node:fs').writeFileSync(" + JSON.stringify(marker) + ", 'oops');",
  ].join("\n");
  fs.writeFileSync(source, code);
  fs.writeFileSync(path.join(root, "private-other.ts"), "throw new Error('private-other-text')");
  fs.writeFileSync(path.join(root, "tsconfig.json"), "not valid JSON");
  const before = fs.readdirSync(root);
  host.choose = async () => source;
  const { text } = await broker.handle(
    { action: "diagnose", sessionId: session.id, commandId: randomUUID() },
    host,
  );
  expect(text).toMatch(/TS2322/);
  expect(text).toContain("cors-wildcard");
  expect(text).toContain("no-commented-credentials");
  expect(text).toContain("[TODO]");
  expect(text).not.toMatch(/private-|node:fs|must-not-run|password/);
  expect(fs.readdirSync(root)).toEqual(before);
  expect(fs.readFileSync(source, "utf8")).toBe(code);
  expect(search).not.toHaveBeenCalled();
  expect(host.execute).toHaveBeenCalledWith(
    { action: "diagnose", name: "private-name.ts", text: code },
    expect.any(String),
    expect.any(AbortSignal),
  );
}, 10000);
it("expands only exact macOS system prefixes without resolving nested links", () => {
  for (const prefix of ["/var", "/tmp"]) {
    const file = prefix + "/nested/link/file.ts";
    expect(expandMacSystemPath(file)).toBe(process.platform === "darwin" ? "/private" + file : file);
    expect(expandMacSystemPath("/private" + file)).toBe("/private" + file);
    expect(expandMacSystemPath(prefix + "-other/file.ts")).toBe(prefix + "-other/file.ts");
  }
});

it("denies oversize, linked, binary and hidden credentials, even under a trusted root", () => {
  const root = folder();
  for (const [name, text] of [
    [".env.js", "test"],
    ["credentials.json", "{}"],
    ["z.ts", "a".repeat(262145)],
    ["canary.js", "\u0000"],
    ["unknown.exe", "foo"],
  ]) {
    const file = path.join(root, name);
    fs.writeFileSync(file, text);
    expect(() => readDiagnosticSnapshot(file)).toThrow();
  }
  const safe = path.join(root, "ok.py");
  fs.writeFileSync(safe, "print('ok')");
  expect(readDiagnosticSnapshot(safe)).toEqual({ name: "ok.py", text: "print('ok')" });
  fs.linkSync(safe, path.join(root, "hard.py"));
  expect(() => readDiagnosticSnapshot(safe)).toThrow();
  const inside = path.join(root, "inside");
  fs.mkdirSync(inside);
  fs.writeFileSync(path.join(inside, "file.ts"), "ok");
  const redirected = path.join(root, "redirected");
  fs.symlinkSync(inside, redirected, "junction");
  expect(() => readDiagnosticSnapshot(path.join(redirected, "file.ts"))).toThrow();
});

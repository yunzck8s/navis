import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  isolatedStdioOptions,
  managedMcpLaunchOptions,
  managedMcpReadiness,
  publicSearchPermit,
} from "../src/main/managedMcp.js";

const tool = { name: "web_search", inputSchema: { type: "object", required: ["query"] } };
const identity = {
  sessionId: "session", taskScope: "task", attemptId: "attempt", serverId: "server",
  installationDigest: "a".repeat(64),
  schemaDigest: createHash("sha256").update(JSON.stringify(tool.inputSchema)).digest("hex"),
};
const grant = { ...identity, expiresAt: Date.now() + 60_000, query: "Kubernetes probe failure" };
const success = { content: [{ type: "text", text: "External result" }] };

describe("managed MCP trials", () => {
  it("admits pinned in-memory modules only and denies all stdio launches", () => {
    const entries = managedMcpReadiness();
    expect(entries.map(({ id }) => id)).toEqual(["pi-web-access", "pi-lens"]);
    for (const entry of entries) {
      expect(entry.available).toBe(true);
      expect(entry.reason).toBeTruthy();
      expect(() => managedMcpLaunchOptions(entry.id, tmpdir())).toThrow();
    }
    expect(() => managedMcpLaunchOptions("user-server", tmpdir())).toThrow();
  });

  it("runs only a local Node probe under an empty home with spaces and no parent environment", () => {
    const root = mkdtempSync(path.join(tmpdir(), "navis managed mcp "));
    try {
      const options = isolatedStdioOptions(root);
      const expected = process.platform === "darwin" ? realpathSync.native(root) : root;
      expect(options.cwd).toBe(expected);
      expect(new Set(Object.values(options.env))).toEqual(new Set([expected]));
      expect(options.shell).toBe(false);
      expect(Object.keys(options.env).sort()).toEqual(["APPDATA", "HOME", "LOCALAPPDATA", "TEMP", "TMP", "TMPDIR", "USERPROFILE"]);
      const result = execFileSync(process.execPath, ["-e",
        "console.log(JSON.stringify({ home: process.env.HOME, cwd: process.cwd(), proxy: !!process.env.HTTP_PROXY, key: !!process.env.OPENAI_API_KEY }))",
      ], { ...options, timeout: 10_000 });
      expect(JSON.parse(result.toString())).toEqual({ home: expected, cwd: expected, proxy: false, key: false });
    } finally {
      rmdirSync(root);
    }
  });

  it("releases only the approved query and only one untrusted result", () => {
    const permit = publicSearchPermit(grant);
    expect(permit.begin(identity, tool)).toEqual({
      name: "web_search", arguments: { query: grant.query, includeContent: false, numResults: 5 },
    });
    expect(permit.finish(identity, success)).toEqual({ source: "untrusted-web", text: "External result" });
    expect(() => permit.finish(identity, success)).toThrow();
  });

  it("revokes stale, replaced, cross-session and cross-attempt calls, including in-flight results", () => {
    for (const key of Object.keys(identity)) {
      const altered = { ...identity, [key]: "different" };
      const before = publicSearchPermit(grant);
      expect(() => before.begin(altered, tool)).toThrow();
      expect(before.signal.aborted).toBe(true);
      const after = publicSearchPermit(grant);
      after.begin(identity, tool);
      expect(() => after.finish(altered, success)).toThrow();
    }
    for (const change of [{ name: "fetch_content" }, { inputSchema: {} }]) {
      expect(() => publicSearchPermit(grant).begin(identity, { ...tool, ...change })).toThrow();
    }
    const permit = publicSearchPermit(grant);
    permit.begin(identity, tool);
    permit.revoke();
    expect(() => permit.finish(identity, success)).toThrow();
    expect(() => publicSearchPermit({ ...grant, expiresAt: 0 })).toThrow();
  });

  it("refuses sensitive queries and oversized or unsupported responses", () => {
    for (const query of ["token=secret", "10.8.0.1", "https://host", "host.local", "log\nline", "x".repeat(257)]) {
      expect(() => publicSearchPermit({ ...grant, query })).toThrow();
    }
    for (const result of [{ ...success, isError: true }, { content: [{ type: "image" }] },
      { content: [{ type: "text", text: "x".repeat(16_385) }] }]) {
      const permit = publicSearchPermit(grant);
      permit.begin(identity, tool);
      expect(() => permit.finish(identity, result)).toThrow();
    }
  });
});

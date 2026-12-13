import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildSessionHarnessEnv,
  getDefaultModelProfiles,
} from "../src/main/authEnvBuilder.js";
import {
  resolveNodeBinary,
  unwrapWindowsCmdShim,
} from "../src/workers/cliBinaryResolver.js";
import { buildChildSpawnEnv } from "../src/workers/cliSpawnHostWorker.js";

const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Three-Track authEnvBuilder & CLI shim resolver", () => {
  const presets = getDefaultModelProfiles();

  it("Track 1 (subscription) clears conflicting API keys and never injects OAuth tokens", () => {
    const claudeSub = presets.find((p) => p.id === "claude-subscription")!;
    const res = buildSessionHarnessEnv({
      profile: claudeSub,
      executionMode: "local",
    });

    expect(res.usesProxyLease).toBe(false);
    expect(res.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(res.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(res.unsetKeys).toContain("ANTHROPIC_API_KEY");
    expect(res.unsetKeys).toContain("ANTHROPIC_BASE_URL");
  });

  it("Track 2 (api-key) injects ONLY ephemeral lease token aimed at proxy and NEVER leaks raw keys", () => {
    const deepseek = presets.find((p) => p.id === "deepseek")!;

    // With ops-daemon lease in VM mode
    const vmRes = buildSessionHarnessEnv({
      profile: deepseek,
      executionMode: "vm",
      proxyBaseUrl: "http://192.168.127.254:18080/proxy/deepseek",
      ephemeralLeaseToken: "lease-256bit-ephemeral-token",
    });
    expect(vmRes.usesProxyLease).toBe(true);
    expect(vmRes.env.ANTHROPIC_BASE_URL).toBe(
      "http://192.168.127.254:18080/proxy/deepseek",
    );
    expect(vmRes.env.ANTHROPIC_API_KEY).toBe("lease-256bit-ephemeral-token");

    // Without ops-daemon lease: must NOT inject any raw key and MUST unset ambient keys
    const noLeaseRes = buildSessionHarnessEnv({
      profile: deepseek,
      executionMode: "vm",
    });
    expect(noLeaseRes.usesProxyLease).toBe(false);
    expect(noLeaseRes.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(noLeaseRes.unsetKeys).toContain("ANTHROPIC_API_KEY");
    expect(noLeaseRes.unsetKeys).toContain("OPENAI_API_KEY");
    expect(noLeaseRes.warnings.length).toBeGreaterThan(0);

    // Child spawn env strips ambient host credentials (case-insensitively on win32)
    const spawnedEnv = buildChildSpawnEnv(
      {
        PATH: "C:\\Windows\\System32",
        Anthropic_Api_Key: "sk-host-ambient-leak",
        OPENAI_API_KEY: "sk-openai-host-leak",
      },
      noLeaseRes.env,
      noLeaseRes.unsetKeys,
      "win32",
    );
    expect(spawnedEnv.Anthropic_Api_Key).toBeUndefined();
    expect(spawnedEnv.ANTHROPIC_API_KEY).toBeUndefined();
    expect(spawnedEnv.OPENAI_API_KEY).toBeUndefined();
    expect(spawnedEnv.PATH).toBe("C:\\Windows\\System32");
  });

  it("Track 3 (external-gateway) blocks raw virtual keys in VM without lease, allows direct in local mode", () => {
    const gateway = presets.find((p) => p.id === "external-gateway-default")!;

    const vmNoLease = buildSessionHarnessEnv({
      profile: gateway,
      executionMode: "vm",
      customGatewayVirtualKey: "vk-secret-123",
    });
    expect(vmNoLease.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(vmNoLease.warnings.length).toBeGreaterThan(0);

    const localDirect = buildSessionHarnessEnv({
      profile: gateway,
      executionMode: "local",
      customGatewayVirtualKey: "vk-secret-123",
    });
    expect(localDirect.env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:4000");
    expect(localDirect.env.ANTHROPIC_API_KEY).toBe("vk-secret-123");
  });

  it("unwraps Windows npm .cmd shims to direct .exe or node script launch", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "navis-shim-"));
    tmpDirs.push(dir);

    const exeTarget = path.join(
      dir,
      "node_modules",
      "@anthropic-ai",
      "claude-code",
      "bin",
      "claude.exe",
    );
    fs.mkdirSync(path.dirname(exeTarget), { recursive: true });
    fs.writeFileSync(exeTarget, "stub");

    const cmdPath = path.join(dir, "claude.cmd");
    fs.writeFileSync(
      cmdPath,
      `@ECHO off\r\n"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe" %*\r\n`,
    );

    const resolved = unwrapWindowsCmdShim(cmdPath);
    expect(resolved).not.toBeNull();
    expect(resolved?.command).toBe(exeTarget);
    expect(resolved?.prefixArgs).toEqual([]);

    // Pattern 2 (.js shim) resolves node.exe (never Electron's process.execPath when isElectron=true)
    const jsTarget = path.join(dir, "node_modules", "@openai", "codex", "bin", "codex.js");
    fs.mkdirSync(path.dirname(jsTarget), { recursive: true });
    fs.writeFileSync(jsTarget, "// cli");
    const jsCmdPath = path.join(dir, "codex.cmd");
    fs.writeFileSync(
      jsCmdPath,
      `@ECHO off\r\n"%_prog%" "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n`,
    );

    const fakeNodeDir = path.join(dir, "node-bin");
    fs.mkdirSync(fakeNodeDir, { recursive: true });
    const fakeNodeExe = path.join(fakeNodeDir, "node.exe");
    fs.writeFileSync(fakeNodeExe, "stub");

    const resolvedJs = unwrapWindowsCmdShim(jsCmdPath, {
      isElectron: true,
      pathEnv: fakeNodeDir,
    });
    expect(resolvedJs?.command).toBe(fakeNodeExe);
    expect(resolvedJs?.prefixArgs).toEqual([jsTarget]);

    // When inside Electron with no node.exe on PATH, never fall back to process.execPath
    expect(
      resolveNodeBinary(undefined, {
        platform: "win32",
        isElectron: true,
        pathEnv: "",
      }),
    ).toBe("node.exe");
  });
});

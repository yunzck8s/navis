import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildSessionHarnessEnv,
  getDefaultModelProfiles,
} from "../src/main/authEnvBuilder.js";
import { unwrapWindowsCmdShim } from "../src/workers/cliBinaryResolver.js";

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

    // Without ops-daemon lease: must NOT inject any raw key
    const noLeaseRes = buildSessionHarnessEnv({
      profile: deepseek,
      executionMode: "vm",
    });
    expect(noLeaseRes.usesProxyLease).toBe(false);
    expect(noLeaseRes.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(noLeaseRes.warnings.length).toBeGreaterThan(0);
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
  });
});

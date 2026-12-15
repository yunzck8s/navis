import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ensureSshVaultDek,
  getNativeBridge,
  isOsCredentialEncryptionAvailable,
  type NavisNativeAddon,
  SSH_VAULT_DEK_BYTES,
  SSH_VAULT_DEK_FILENAME,
  sealSshVaultDek,
  unsealSshVaultDek,
} from "../src/main/nativeBridge.js";

function makeFakeNativeBridge(opts: {
  nativeLoaded: boolean;
  capabilities: string[];
  encryptSecret?: (plaintext: string) => string;
  decryptSecret?: (ciphertext: string) => string;
}): NavisNativeAddon {
  const real = getNativeBridge();
  return {
    ...real,
    nativeInfo: () => ({
      version: "0.1.0-test",
      platform: process.platform,
      arch: process.arch,
      nativeLoaded: opts.nativeLoaded,
      capabilities: opts.capabilities,
    }),
    encryptSecret:
      opts.encryptSecret ??
      ((plaintext) => `plain-v1:${Buffer.from(plaintext, "utf8").toString("base64")}`),
    decryptSecret:
      opts.decryptSecret ??
      ((ciphertext) =>
        Buffer.from(
          ciphertext.replace(/^plain-v1:/, ""),
          "base64",
        ).toString("utf8")),
  };
}

describe("nativeBridge — SSH Vault DEK Sealing & Security Guardrails", () => {
  let tmpDir: string;
  let origAllowInsecure: string | undefined;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "navis-ssh-dek-test-"));
    origAllowInsecure = process.env.NAVIS_ALLOW_INSECURE_VAULT_FALLBACK;
    delete process.env.NAVIS_ALLOW_INSECURE_VAULT_FALLBACK;
  });

  afterEach(() => {
    if (origAllowInsecure === undefined) {
      delete process.env.NAVIS_ALLOW_INSECURE_VAULT_FALLBACK;
    } else {
      process.env.NAVIS_ALLOW_INSECURE_VAULT_FALLBACK = origAllowInsecure;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("refuses plain-v1 fallback and unavailable OS crypto in production with VAULT_LOCKED error", () => {
    const fallbackBridge = makeFakeNativeBridge({
      nativeLoaded: false,
      capabilities: ["safe_fs_fallback"],
    });
    expect(isOsCredentialEncryptionAvailable(fallbackBridge)).toBe(false);

    // Must refuse generating/sealing a DEK without OS crypto.
    let caught: Error | null = null;
    try {
      ensureSshVaultDek(tmpDir, fallbackBridge);
    } catch (err) {
      caught = err as Error;
    }
    expect(caught).not.toBeNull();
    expect(caught!.message).toContain("NAVIS_SSH_ERR:");
    expect(caught!.message).toContain('"code":"VAULT_LOCKED"');
    expect(caught!.message).toContain('"httpStatus":423');
    // Zero files or temp artifacts left behind.
    expect(fs.readdirSync(tmpDir)).toEqual([]);

    // Must refuse unsealing an existing plain-v1 blob even if OS crypto IS available!
    const dpapiBridge = makeFakeNativeBridge({
      nativeLoaded: true,
      capabilities: ["dpapi_credentials"],
      encryptSecret: (p) => `dpapi:${Buffer.from(p, "utf8").toString("base64")}`,
      decryptSecret: (c) =>
        Buffer.from(c.replace(/^dpapi:/, ""), "base64").toString("utf8"),
    });
    expect(isOsCredentialEncryptionAvailable(dpapiBridge)).toBe(true);

    const fakeDekB64 = Buffer.alloc(32, 0xaa).toString("base64");
    const plainBlob = `plain-v1:${Buffer.from(fakeDekB64, "utf8").toString("base64")}`;
    fs.writeFileSync(
      path.join(tmpDir, SSH_VAULT_DEK_FILENAME),
      plainBlob,
      "utf8",
    );

    expect(() => ensureSshVaultDek(tmpDir, dpapiBridge)).toThrow(
      /VAULT_LOCKED.*plain-v1|plain-v1.*VAULT_LOCKED/,
    );

    // Must also refuse if a misbehaving bridge returns plain-v1: during seal.
    const lyingBridge = makeFakeNativeBridge({
      nativeLoaded: true,
      capabilities: ["keychain_credentials"],
    });
    expect(() => sealSshVaultDek(Buffer.alloc(32, 0x11), lyingBridge)).toThrow(
      /plain-v1/,
    );
  });

  it("seals and unseals a 32-byte DEK atomically with OS-backed crypto (real DPAPI when available)", () => {
    const realBridge = getNativeBridge();
    const bridge = isOsCredentialEncryptionAvailable(realBridge)
      ? realBridge
      : makeFakeNativeBridge({
          nativeLoaded: true,
          capabilities: ["keychain_credentials"],
          encryptSecret: (p) => `sealed:${Buffer.from(p, "utf8").toString("base64")}`,
          decryptSecret: (c) =>
            Buffer.from(c.replace(/^sealed:/, ""), "base64").toString("utf8"),
        });

    const dek1 = ensureSshVaultDek(tmpDir, bridge);
    expect(dek1.length).toBe(SSH_VAULT_DEK_BYTES);
    const dek1Hex = dek1.toString("hex");
    dek1.fill(0);

    const sealedPath = path.join(tmpDir, SSH_VAULT_DEK_FILENAME);
    expect(fs.existsSync(sealedPath)).toBe(true);
    const diskText = fs.readFileSync(sealedPath, "utf8");
    expect(diskText.startsWith("plain-v1:")).toBe(false);
    expect(diskText).not.toContain(dek1Hex);

    const dek2 = ensureSshVaultDek(tmpDir, bridge);
    expect(dek2.length).toBe(SSH_VAULT_DEK_BYTES);
    expect(dek2.toString("hex")).toBe(dek1Hex);
    dek2.fill(0);
  });

  it("supports explicit NAVIS_ALLOW_INSECURE_VAULT_FALLBACK=1 override for dev/tests and rejects wrong-length DEKs", () => {
    process.env.NAVIS_ALLOW_INSECURE_VAULT_FALLBACK = "1";
    const fallbackBridge = makeFakeNativeBridge({
      nativeLoaded: false,
      capabilities: ["safe_fs_fallback"],
    });

    const dek1 = ensureSshVaultDek(tmpDir, fallbackBridge);
    expect(dek1.length).toBe(32);
    const hex = dek1.toString("hex");
    dek1.fill(0);

    const dek2 = ensureSshVaultDek(tmpDir, fallbackBridge);
    expect(dek2.toString("hex")).toBe(hex);
    dek2.fill(0);

    // Rejects invalid DEK length on seal and unseal.
    expect(() => sealSshVaultDek(Buffer.alloc(16), fallbackBridge)).toThrow(
      /VAULT_LOCKED/,
    );
    const shortSealed = fallbackBridge.encryptSecret(
      Buffer.alloc(16).toString("base64"),
    );
    expect(() => unsealSshVaultDek(shortSealed, fallbackBridge)).toThrow(
      /VAULT_LOCKED/,
    );
  });
});

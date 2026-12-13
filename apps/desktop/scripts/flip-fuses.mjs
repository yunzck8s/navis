#!/usr/bin/env node
/**
 * Hardens production Electron binaries using @electron/fuses.
 * Mirrors Claude Desktop's locked security fuses configuration.
 *
 * Used both as an electron-builder `afterPack` hook (default export)
 * and as a standalone CLI:
 *   node scripts/flip-fuses.mjs <path-to-electron-executable>
 *   node scripts/flip-fuses.mjs --verify-config
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import { FuseV1Options, FuseVersion, flipFuses } from "@electron/fuses";

export const NAVIS_SECURITY_FUSES = {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
};

export async function applyNavisFuses(electronBinaryPath) {
  if (!electronBinaryPath || !existsSync(electronBinaryPath)) {
    throw new Error(`Electron binary not found at: ${electronBinaryPath}`);
  }
  await flipFuses(electronBinaryPath, NAVIS_SECURITY_FUSES);
  return { binaryPath: electronBinaryPath, fuses: NAVIS_SECURITY_FUSES };
}

/**
 * electron-builder afterPack hook.
 */
export default async function afterPack(context) {
  const { appOutDir, electronPlatformName, packager } = context;
  const productFilename = packager.appInfo.productFilename;

  let executablePath;
  if (electronPlatformName === "win32") {
    executablePath = join(appOutDir, `${productFilename}.exe`);
  } else if (electronPlatformName === "darwin") {
    executablePath = join(
      appOutDir,
      `${productFilename}.app`,
      "Contents",
      "MacOS",
      productFilename,
    );
  } else {
    executablePath = join(appOutDir, productFilename);
  }

  console.log(`[navis:fuses] Locking Electron fuses on ${executablePath}`);
  await applyNavisFuses(executablePath);
  console.log("[navis:fuses] All production security fuses locked.");
}

const isMain =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/"));

if (isMain) {
  const arg = process.argv[2];
  if (arg === "--verify-config") {
    const requiredFalse = [
      FuseV1Options.RunAsNode,
      FuseV1Options.EnableNodeOptionsEnvironmentVariable,
      FuseV1Options.EnableNodeCliInspectArguments,
    ];
    const requiredTrue = [
      FuseV1Options.EnableCookieEncryption,
      FuseV1Options.EnableEmbeddedAsarIntegrityValidation,
      FuseV1Options.OnlyLoadAppFromAsar,
    ];
    for (const k of requiredFalse) {
      if (NAVIS_SECURITY_FUSES[k] !== false) {
        console.error(`Fuse ${k} must be false`);
        process.exit(1);
      }
    }
    for (const k of requiredTrue) {
      if (NAVIS_SECURITY_FUSES[k] !== true) {
        console.error(`Fuse ${k} must be true`);
        process.exit(1);
      }
    }
    console.log("[navis:fuses] Security fuse configuration verified:", NAVIS_SECURITY_FUSES);
    process.exit(0);
  }

  if (!arg) {
    console.error("Usage: node scripts/flip-fuses.mjs <electron-binary-path> | --verify-config");
    process.exit(1);
  }

  applyNavisFuses(arg)
    .then(() => console.log("[navis:fuses] Applied successfully."))
    .catch((err) => {
      console.error("[navis:fuses] Failed:", err);
      process.exit(1);
    });
}

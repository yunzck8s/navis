#!/usr/bin/env node
/**
 * build-manifest.mjs — Generates and verifies vm-bundle-manifest.json for the
 * Navis 4-disk Linux Micro-VM bundle (vmlinux, initrd-micro, rootfs, navis-bin,
 * sessionDisk metadata, and optional binary delta patch entries).
 *
 * Zero external dependencies (Node.js 20+ ESM).
 *
 * Usage:
 *   node build/vm-image/scripts/build-manifest.mjs \
 *     --version 0.1.0 --arch x64 --input-dir build/vm-image/dist \
 *     --base-url https://github.com/yunzck8s/navis/releases/download/vm-image-v0.1.0 \
 *     --output build/vm-image/dist/vm-bundle-manifest.x64.json
 *
 *   node build/vm-image/scripts/build-manifest.mjs --verify <manifest.json> --input-dir <dir>
 *   node build/vm-image/scripts/build-manifest.mjs --self-test
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REQUIRED_COMPONENTS = ["vmlinux", "initrd-micro", "rootfs", "navis-bin"];
const VALID_ARCHES = new Set(["x64", "arm64"]);
const SHA256_RE = /^[a-f0-9]{64}$/;

/**
 * Stream-hash a file with SHA-256 and return { size, sha256 }.
 */
export async function hashFile(filePath) {
  const stat = await fsp.stat(filePath);
  const hash = crypto.createHash("sha256");
  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", resolve);
  });
  return {
    size: stat.size,
    sha256: hash.digest("hex"),
  };
}

/**
 * Resolve candidate filenames for a component inside inputDir.
 */
function componentCandidates(component, arch, diskFormat) {
  const ext = diskFormat === "vhdx" ? "vhdx" : "img";
  switch (component) {
    case "vmlinux":
      return [`vmlinux.${arch}`, "vmlinux"];
    case "initrd-micro":
      return [`initrd-micro.${arch}.img`, `initrd-micro.${arch}`, "initrd-micro.img", "initrd-micro"];
    case "rootfs":
      return [`rootfs.${arch}.${ext}`, `rootfs.${ext}`, `rootfs.${arch}.img`, "rootfs.img"];
    case "navis-bin":
      return [`navis-bin.${arch}.${ext}`, `navis-bin.${ext}`, `navis-bin.${arch}.img`, "navis-bin.img"];
    default:
      return [component];
  }
}

function joinUrl(baseUrl, filename) {
  if (!baseUrl) return filename;
  return `${baseUrl.replace(/\/+$/, "")}/${filename}`;
}

/**
 * Read optional `.sha256` sidecar file if present (format: "<hex>  <filename>").
 */
async function readSha256Sidecar(filePath) {
  const sidecarPath = `${filePath}.sha256`;
  try {
    const raw = (await fsp.readFile(sidecarPath, "utf8")).trim();
    const token = raw.split(/\s+/)[0]?.toLowerCase();
    if (token && SHA256_RE.test(token)) {
      return token;
    }
  } catch {
    // Sidecar is optional
  }
  return null;
}

/**
 * Inspect a single component inside inputDir (supports raw-only, zst-only, or both).
 */
async function resolveComponent(inputDir, component, arch, diskFormat, baseUrl) {
  const candidates = componentCandidates(component, arch, diskFormat);

  for (const name of candidates) {
    const rawPath = path.join(inputDir, name);
    const zstName = `${name}.zst`;
    const zstPath = path.join(inputDir, zstName);

    const hasRaw = fs.existsSync(rawPath);
    const hasZst = fs.existsSync(zstPath);
    if (!hasRaw && !hasZst) continue;

    const entry = {
      filename: name,
    };

    if (hasRaw) {
      const { size, sha256 } = await hashFile(rawPath);
      const sidecar = await readSha256Sidecar(rawPath);
      if (sidecar && sidecar !== sha256) {
        throw new Error(
          `SHA-256 sidecar mismatch for ${name}: sidecar=${sidecar} actual=${sha256}`
        );
      }
      entry.rawSize = size;
      entry.rawSha256 = sha256;
    } else {
      const sidecar = await readSha256Sidecar(rawPath);
      if (sidecar) {
        entry.rawSha256 = sidecar;
      }
    }

    if (hasZst) {
      const { size, sha256 } = await hashFile(zstPath);
      const sidecar = await readSha256Sidecar(zstPath);
      if (sidecar && sidecar !== sha256) {
        throw new Error(
          `SHA-256 sidecar mismatch for ${zstName}: sidecar=${sidecar} actual=${sha256}`
        );
      }
      entry.compression = "zstd";
      entry.compressedFilename = zstName;
      entry.compressedSize = size;
      entry.compressedSha256 = sha256;
      entry.url = joinUrl(baseUrl, zstName);
    } else {
      entry.compression = "none";
      entry.url = joinUrl(baseUrl, name);
    }

    return entry;
  }

  throw new Error(
    `Missing required component '${component}' in ${inputDir} (tried: ${candidates.join(", ")})`
  );
}

/**
 * Normalize and enrich optional binary delta patch entries.
 */
async function resolveDeltas(deltasInput, inputDir, version, baseUrl) {
  if (!deltasInput || deltasInput.length === 0) return [];
  const results = [];

  for (const d of deltasInput) {
    if (!REQUIRED_COMPONENTS.includes(d.component)) {
      throw new Error(`Invalid delta component: ${d.component}`);
    }
    if (!d.fromVersion || !d.filename) {
      throw new Error(`Delta entry requires 'fromVersion' and 'filename'`);
    }

    const patchPath = path.join(inputDir, d.filename);
    let size = d.size;
    let sha256 = d.sha256;

    if (fs.existsSync(patchPath)) {
      const hashed = await hashFile(patchPath);
      size = hashed.size;
      sha256 = hashed.sha256;
    }

    results.push({
      component: d.component,
      fromVersion: d.fromVersion,
      toVersion: d.toVersion || version,
      algorithm: d.algorithm || "bsdiff+zstd",
      filename: d.filename,
      url: d.url || joinUrl(baseUrl, d.filename),
      size,
      sha256,
      sourceSha256: d.sourceSha256 || null,
      targetSha256: d.targetSha256 || null,
    });
  }

  return results;
}

/**
 * Build a complete vm-bundle-manifest object.
 */
export async function buildManifest({
  version,
  arch,
  inputDir,
  platform,
  diskFormat,
  baseUrl = "",
  minAppVersion = "0.1.0",
  deltas = [],
  generatedAt = new Date().toISOString(),
}) {
  if (!version || typeof version !== "string") {
    throw new Error("version is required");
  }
  if (!VALID_ARCHES.has(arch)) {
    throw new Error(`Unsupported arch '${arch}' (expected x64 or arm64)`);
  }

  const resolvedPlatform = platform || (arch === "x64" ? "win32" : "darwin");
  const resolvedFormat = diskFormat || (resolvedPlatform === "win32" ? "vhdx" : "raw");

  const components = {};
  for (const name of REQUIRED_COMPONENTS) {
    components[name] = await resolveComponent(inputDir, name, arch, resolvedFormat, baseUrl);
  }

  const resolvedDeltas = await resolveDeltas(deltas, inputDir, version, baseUrl);

  const manifest = {
    schemaVersion: 1,
    bundleVersion: version,
    generatedAt,
    arch,
    platform: resolvedPlatform,
    diskFormat: resolvedFormat,
    minAppVersion,
    components,
    sessionDisk: {
      label: "navis-session",
      filesystem: "ext4",
      defaultSizeMB: 8192,
      format: resolvedFormat,
    },
    deltas: resolvedDeltas,
  };

  validateManifest(manifest);
  return manifest;
}

/**
 * Validate manifest object schema and invariants. Throws on any violation.
 */
export function validateManifest(manifest) {
  assert.ok(manifest && typeof manifest === "object", "manifest must be an object");
  assert.equal(manifest.schemaVersion, 1, "schemaVersion must be 1");
  assert.ok(
    typeof manifest.bundleVersion === "string" && manifest.bundleVersion.length > 0,
    "bundleVersion must be a non-empty string"
  );
  assert.ok(VALID_ARCHES.has(manifest.arch), `invalid arch: ${manifest.arch}`);
  assert.ok(
    manifest.diskFormat === "vhdx" || manifest.diskFormat === "raw",
    `invalid diskFormat: ${manifest.diskFormat}`
  );
  assert.ok(
    manifest.components && typeof manifest.components === "object",
    "components map is required"
  );

  for (const name of REQUIRED_COMPONENTS) {
    const comp = manifest.components[name];
    assert.ok(comp && typeof comp === "object", `missing required component '${name}'`);
    assert.ok(
      typeof comp.filename === "string" && comp.filename.length > 0,
      `component '${name}' missing filename`
    );
    assert.ok(
      typeof comp.url === "string" && comp.url.length > 0,
      `component '${name}' missing url`
    );

    const hasRawHash = typeof comp.rawSha256 === "string" && SHA256_RE.test(comp.rawSha256);
    const hasCompressedHash =
      typeof comp.compressedSha256 === "string" && SHA256_RE.test(comp.compressedSha256);
    assert.ok(
      hasRawHash || hasCompressedHash,
      `component '${name}' must include valid rawSha256 or compressedSha256`
    );

    if (comp.rawSize !== undefined) {
      assert.ok(
        Number.isInteger(comp.rawSize) && comp.rawSize > 0,
        `component '${name}' rawSize must be a positive integer`
      );
    }
    if (comp.compression === "zstd") {
      assert.ok(
        typeof comp.compressedFilename === "string" && comp.compressedFilename.endsWith(".zst"),
        `component '${name}' compressedFilename must end with .zst`
      );
      assert.ok(
        Number.isInteger(comp.compressedSize) && comp.compressedSize > 0,
        `component '${name}' compressedSize must be a positive integer`
      );
      assert.ok(hasCompressedHash, `component '${name}' missing valid compressedSha256`);
    }
  }

  assert.equal(manifest.sessionDisk?.label, "navis-session", "sessionDisk.label must be navis-session");
  assert.equal(manifest.sessionDisk?.filesystem, "ext4", "sessionDisk.filesystem must be ext4");

  assert.ok(Array.isArray(manifest.deltas), "deltas must be an array");
  for (const delta of manifest.deltas) {
    assert.ok(
      REQUIRED_COMPONENTS.includes(delta.component),
      `invalid delta component: ${delta.component}`
    );
    assert.ok(typeof delta.fromVersion === "string" && delta.fromVersion.length > 0, "delta.fromVersion required");
    assert.ok(typeof delta.toVersion === "string" && delta.toVersion.length > 0, "delta.toVersion required");
    assert.ok(typeof delta.filename === "string" && delta.filename.length > 0, "delta.filename required");
    assert.ok(Number.isInteger(delta.size) && delta.size > 0, "delta.size must be positive integer");
    assert.ok(
      typeof delta.sha256 === "string" && SHA256_RE.test(delta.sha256),
      "delta.sha256 must be valid 64-hex SHA-256"
    );
  }

  return true;
}

/**
 * Verify a manifest's declared files and checksums against an artifact directory.
 */
export async function verifyManifestOnDisk(manifest, inputDir) {
  validateManifest(manifest);

  for (const name of REQUIRED_COMPONENTS) {
    const comp = manifest.components[name];
    const rawPath = path.join(inputDir, comp.filename);
    const zstPath = comp.compressedFilename ? path.join(inputDir, comp.compressedFilename) : null;

    let verifiedAtLeastOne = false;

    if (fs.existsSync(rawPath)) {
      const actual = await hashFile(rawPath);
      if (comp.rawSize !== undefined && actual.size !== comp.rawSize) {
        throw new Error(`Size mismatch for ${comp.filename}: expected ${comp.rawSize}, got ${actual.size}`);
      }
      if (comp.rawSha256 && actual.sha256 !== comp.rawSha256) {
        throw new Error(`SHA-256 mismatch for ${comp.filename}: expected ${comp.rawSha256}, got ${actual.sha256}`);
      }
      verifiedAtLeastOne = true;
    }

    if (zstPath && fs.existsSync(zstPath)) {
      const actual = await hashFile(zstPath);
      if (actual.size !== comp.compressedSize) {
        throw new Error(
          `Size mismatch for ${comp.compressedFilename}: expected ${comp.compressedSize}, got ${actual.size}`
        );
      }
      if (actual.sha256 !== comp.compressedSha256) {
        throw new Error(
          `SHA-256 mismatch for ${comp.compressedFilename}: expected ${comp.compressedSha256}, got ${actual.sha256}`
        );
      }
      verifiedAtLeastOne = true;
    }

    if (!verifiedAtLeastOne) {
      throw new Error(`No artifact file found on disk for component '${name}' in ${inputDir}`);
    }
  }

  for (const delta of manifest.deltas) {
    const patchPath = path.join(inputDir, delta.filename);
    if (!fs.existsSync(patchPath)) {
      throw new Error(`Missing delta patch file on disk: ${delta.filename}`);
    }
    const actual = await hashFile(patchPath);
    if (actual.size !== delta.size || actual.sha256 !== delta.sha256) {
      throw new Error(`Delta integrity mismatch for ${delta.filename}`);
    }
  }

  return true;
}

/**
 * Self-test mode: verifies x64 (vhdx) + arm64 (raw) generation, delta entries,
 * sidecar verification, on-disk checksum verification, and tamper detection.
 */
async function runSelfTest() {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "navis-vm-manifest-selftest-"));
  try {
    // 1. x64 Windows VHDX bundle with raw + .zst + sidecars + binary delta patch
    const x64Dir = path.join(tmpDir, "x64");
    await fsp.mkdir(x64Dir, { recursive: true });

    const x64Payloads = {
      "vmlinux.x64": Buffer.from("ELF-SYNTHETIC-LINUX-KERNEL-X64-0123456789"),
      "vmlinux.x64.zst": Buffer.from("ZSTD-COMPRESSED-KERNEL-X64"),
      "initrd-micro.x64.img": Buffer.from("CPIO-SYNTHETIC-INITRD-MICRO-X64"),
      "initrd-micro.x64.img.zst": Buffer.from("ZSTD-COMPRESSED-INITRD-X64"),
      "rootfs.x64.vhdx": Buffer.from("vhdxfile-SYNTHETIC-DEBIAN-BOOKWORM-ROOTFS-X64"),
      "rootfs.x64.vhdx.zst": Buffer.from("ZSTD-COMPRESSED-ROOTFS-VHDX-X64"),
      "navis-bin.x64.vhdx": Buffer.from("vhdxfile-SYNTHETIC-NAVIS-BIN-OVERLAY-X64"),
      "navis-bin.x64.vhdx.zst": Buffer.from("ZSTD-COMPRESSED-NAVIS-BIN-X64"),
      "rootfs.x64.0.0.9-to-0.1.0.patch.zst": Buffer.from("BSDIFF-DELTA-PATCH-BYTES"),
    };

    for (const [name, buf] of Object.entries(x64Payloads)) {
      const fullPath = path.join(x64Dir, name);
      await fsp.writeFile(fullPath, buf);
      const sha = crypto.createHash("sha256").update(buf).digest("hex");
      await fsp.writeFile(`${fullPath}.sha256`, `${sha}  ${name}\n`, "utf8");
    }

    const rootfsSha = crypto.createHash("sha256").update(x64Payloads["rootfs.x64.vhdx"]).digest("hex");
    const x64Manifest = await buildManifest({
      version: "0.1.0",
      arch: "x64",
      inputDir: x64Dir,
      baseUrl: "https://example.invalid/releases/vm-image-v0.1.0",
      deltas: [
        {
          component: "rootfs",
          fromVersion: "0.0.9",
          algorithm: "bsdiff+zstd",
          filename: "rootfs.x64.0.0.9-to-0.1.0.patch.zst",
          sourceSha256: "0".repeat(64),
          targetSha256: rootfsSha,
        },
      ],
    });

    assert.equal(x64Manifest.platform, "win32");
    assert.equal(x64Manifest.diskFormat, "vhdx");
    assert.equal(x64Manifest.components.rootfs.rawSha256, rootfsSha);
    assert.equal(x64Manifest.components["navis-bin"].filename, "navis-bin.x64.vhdx");
    assert.equal(x64Manifest.deltas.length, 1);
    assert.equal(x64Manifest.deltas[0].targetSha256, rootfsSha);

    await verifyManifestOnDisk(x64Manifest, x64Dir);

    // 2. Negative test: tamper with 1 byte in rootfs.x64.vhdx.zst and confirm detection
    const zstTarget = path.join(x64Dir, "rootfs.x64.vhdx.zst");
    const origBytes = await fsp.readFile(zstTarget);
    const tampered = Buffer.from(origBytes);
    tampered[0] ^= 0xff;
    await fsp.writeFile(zstTarget, tampered);

    await assert.rejects(
      () => verifyManifestOnDisk(x64Manifest, x64Dir),
      /SHA-256 mismatch/,
      "tampered compressed artifact must fail verification"
    );

    // 3. arm64 macOS raw ext4 bundle test
    const armDir = path.join(tmpDir, "arm64");
    await fsp.mkdir(armDir, { recursive: true });
    const armPayloads = {
      "vmlinux.arm64": Buffer.from("ARM64-IMAGE-KERNEL-BYTES"),
      "initrd-micro.arm64.img": Buffer.from("CPIO-INITRD-ARM64"),
      "rootfs.arm64.img": Buffer.from("EXT4-ROOTFS-ARM64"),
      "rootfs.arm64.img.zst": Buffer.from("ZSTD-ROOTFS-ARM64"),
      "navis-bin.arm64.img": Buffer.from("EXT4-NAVIS-BIN-ARM64"),
    };
    for (const [name, buf] of Object.entries(armPayloads)) {
      await fsp.writeFile(path.join(armDir, name), buf);
    }

    const armManifest = await buildManifest({
      version: "0.1.0",
      arch: "arm64",
      inputDir: armDir,
    });
    assert.equal(armManifest.platform, "darwin");
    assert.equal(armManifest.diskFormat, "raw");
    assert.equal(armManifest.components["navis-bin"].filename, "navis-bin.arm64.img");
    assert.equal(armManifest.components["navis-bin"].compression, "none");
    assert.equal(armManifest.components.rootfs.compression, "zstd");
    await verifyManifestOnDisk(armManifest, armDir);

    // 4. Negative schema validation test
    const broken = structuredClone(armManifest);
    delete broken.components["navis-bin"];
    assert.throws(() => validateManifest(broken), /missing required component 'navis-bin'/);

    console.log(
      "[build-manifest --self-test] PASS: x64 (vhdx+zstd+deltas), arm64 (raw+zstd), tamper detection, and schema guard all verified."
    );
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
}

function parseArgs(argv) {
  const args = {
    selfTest: false,
    verify: null,
    version: "0.1.0",
    arch: "x64",
    platform: null,
    diskFormat: null,
    inputDir: null,
    baseUrl: "",
    minAppVersion: "0.1.0",
    deltasPath: null,
    output: null,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    switch (a) {
      case "--self-test":
        args.selfTest = true;
        break;
      case "--verify":
        args.verify = argv[++i];
        break;
      case "--version":
        args.version = argv[++i];
        break;
      case "--arch":
        args.arch = argv[++i];
        break;
      case "--platform":
        args.platform = argv[++i];
        break;
      case "--disk-format":
        args.diskFormat = argv[++i];
        break;
      case "--input-dir":
        args.inputDir = argv[++i];
        break;
      case "--base-url":
        args.baseUrl = argv[++i];
        break;
      case "--min-app-version":
        args.minAppVersion = argv[++i];
        break;
      case "--deltas":
        args.deltasPath = argv[++i];
        break;
      case "--output":
        args.output = argv[++i];
        break;
      case "--help":
      case "-h":
        args.help = true;
        break;
      default:
        throw new Error(`Unknown option: ${a}`);
    }
  }
  return args;
}

function printUsage() {
  console.log(`Usage: node build-manifest.mjs [options]

Options:
  --version <semver>        Bundle version (default: 0.1.0)
  --arch <x64|arm64>        Target CPU architecture (default: x64)
  --platform <win32|darwin> Target host OS (default: x64->win32, arm64->darwin)
  --disk-format <vhdx|raw>  Disk format (default: win32->vhdx, darwin->raw)
  --input-dir <dir>         Directory containing built VM bundle artifacts
  --base-url <url>          Optional download URL prefix for artifact entries
  --deltas <file.json>      Optional JSON array of binary delta patch entries
  --output <path>           Output manifest JSON path (default: <input-dir>/vm-bundle-manifest.json)
  --verify <manifest.json>  Validate manifest schema (and checksums if --input-dir is passed)
  --self-test               Run built-in end-to-end self-test suite
  --help                    Show this help message`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printUsage();
    return;
  }

  if (args.selfTest) {
    await runSelfTest();
    return;
  }

  if (args.verify) {
    const manifest = JSON.parse(await fsp.readFile(args.verify, "utf8"));
    if (args.inputDir) {
      await verifyManifestOnDisk(manifest, path.resolve(args.inputDir));
      console.log(`Verified manifest schema and artifact checksums: ${args.verify}`);
    } else {
      validateManifest(manifest);
      console.log(`Verified manifest schema: ${args.verify}`);
    }
    return;
  }

  if (!args.inputDir) {
    throw new Error("--input-dir is required when generating a manifest (or pass --self-test)");
  }

  const inputDir = path.resolve(args.inputDir);
  let deltas = [];
  if (args.deltasPath) {
    deltas = JSON.parse(await fsp.readFile(path.resolve(args.deltasPath), "utf8"));
  }

  const manifest = await buildManifest({
    version: args.version,
    arch: args.arch,
    platform: args.platform,
    diskFormat: args.diskFormat,
    inputDir,
    baseUrl: args.baseUrl,
    minAppVersion: args.minAppVersion,
    deltas,
  });

  const outputPath = args.output
    ? path.resolve(args.output)
    : path.join(inputDir, "vm-bundle-manifest.json");
  await fsp.mkdir(path.dirname(outputPath), { recursive: true });
  await fsp.writeFile(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(`Wrote VM bundle manifest: ${outputPath}`);
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  main().catch((err) => {
    console.error(`[build-manifest] ERROR: ${err.message}`);
    process.exit(1);
  });
}

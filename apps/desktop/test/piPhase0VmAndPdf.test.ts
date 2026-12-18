import { createHash, randomUUID } from "node:crypto";
import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  createEditToolDefinition,
  createReadToolDefinition,
  resizeImage,
  type ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";
import {
  createVmOperations,
  normalizeVmOperationPath,
  validateRawVmInputPath,
  VM_MAX_FS_READ_BYTES,
  VmPathContainmentError,
  VmTruncatedEditError,
} from "../src/workers/pi/vmOperations.js";
import {
  createMinimalSyntheticPdf,
  extractPdfText,
  inspectPdfBuffer,
  parsePdfPageRange,
  type PdfExtractionProgress,
} from "../src/workers/pi/readPdfPipeline.js";
import type {
  PiHostToolBridge,
  VmExecRpcResult,
  VmFsReadRpcResult,
  VmFsWriteRpcResult,
} from "../src/workers/pi/types.js";

/* -------------------------------------------------------------------------- */
/*  Fake guestd Harness Matching services/guestd/internal/daemon/fs_ops.go    */
/* -------------------------------------------------------------------------- */

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function buildSizedTextFileWithSentinel(
  targetByteLength: number,
  sentinel: string,
): Buffer {
  const header = "LINE_1_ORIGINAL_VALUE\n";
  const footer = `\n${sentinel}\n`;
  const headerBytes = Buffer.byteLength(header, "utf8");
  const footerBytes = Buffer.byteLength(footer, "utf8");
  const fillerLen = targetByteLength - headerBytes - footerBytes;
  if (fillerLen < 0) {
    throw new Error("targetByteLength too small for header + footer");
  }
  const chunk = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcde\n"; // 64 bytes
  const repeatCount = Math.floor(fillerLen / chunk.length);
  const remainder = fillerLen % chunk.length;
  const body = chunk.repeat(repeatCount) + "x".repeat(remainder);
  const buf = Buffer.from(header + body + footer, "utf8");
  if (buf.byteLength !== targetByteLength) {
    throw new Error(`Expected ${targetByteLength} bytes, got ${buf.byteLength}`);
  }
  return buf;
}

function createFakeGuestdBridge(initialFiles: Record<string, Buffer>, dirs: string[] = []) {
  const files = new Map<string, Buffer>(
    Object.entries(initialFiles).map(([k, v]) => [k, Buffer.from(v)]),
  );
  const dirSet = new Set<string>(dirs);
  const readCalls: Array<{ path: string; maxBytes?: number }> = [];
  const writeCalls: Array<{ path: string; bytes: number }> = [];

  const bridge: PiHostToolBridge = {
    async vmFsRead(_sessionId, params): Promise<VmFsReadRpcResult> {
      readCalls.push({ path: params.path, maxBytes: params.maxBytes });
      if (dirSet.has(params.path)) {
        return {
          content: "",
          encoding: "utf8",
          sizeBytes: 0,
          truncated: false,
          isDir: true,
          mtimeMs: Date.now(),
        };
      }
      const buf = files.get(params.path);
      if (!buf) {
        throw new Error(`ENOENT: ${params.path}`);
      }
      // Match services/guestd/internal/daemon/fs_ops.go: maxFSReadBytes = 8 MiB
      const limit = Math.min(
        params.maxBytes ?? VM_MAX_FS_READ_BYTES,
        VM_MAX_FS_READ_BYTES,
      );
      const truncated = buf.byteLength > limit;
      const slice = truncated ? buf.subarray(0, limit) : buf;
      return {
        content: slice.toString("base64"),
        encoding: "base64",
        sizeBytes: buf.byteLength,
        truncated,
        isDir: false,
        mtimeMs: 1_700_000_000_000,
      };
    },
    async vmFsWrite(_sessionId, params): Promise<VmFsWriteRpcResult> {
      const nextBuf =
        params.encoding === "base64"
          ? Buffer.from(params.content, "base64")
          : Buffer.from(params.content, "utf8");
      writeCalls.push({ path: params.path, bytes: nextBuf.byteLength });
      // Faithfully models guestd O_TRUNC overwrite behavior
      files.set(params.path, nextBuf);
      return { path: params.path, bytesWritten: nextBuf.byteLength };
    },
    async vmExec(_sessionId, params): Promise<VmExecRpcResult> {
      if (params.command === "test" && params.args[0] === "-e") {
        const target = params.args[1] ?? "";
        const exists = files.has(target) || dirSet.has(target);
        return {
          exitCode: exists ? 0 : 1,
          stdout: "",
          stderr: "",
          truncated: false,
          timedOut: false,
          durationMs: 1,
        };
      }
      if (params.command === "ls") {
        const target = params.args[params.args.length - 1] ?? "";
        const prefix = target.endsWith("/") ? target : `${target}/`;
        const names = new Set<string>();
        for (const key of files.keys()) {
          if (key.startsWith(prefix)) {
            const rest = key.slice(prefix.length);
            const first = rest.split("/")[0];
            if (first) names.add(first);
          }
        }
        return {
          exitCode: 0,
          stdout: Array.from(names).join("\n"),
          stderr: "",
          truncated: false,
          timedOut: false,
          durationMs: 1,
        };
      }
      if (params.command === "find") {
        const prefix = params.cwd.endsWith("/") ? params.cwd : `${params.cwd}/`;
        const rels: string[] = [];
        for (const key of files.keys()) {
          if (key.startsWith(prefix)) {
            rels.push(`./${key.slice(prefix.length)}`);
          }
        }
        return {
          exitCode: 0,
          stdout: rels.join("\n"),
          stderr: "",
          truncated: false,
          timedOut: false,
          durationMs: 1,
        };
      }
      return {
        exitCode: 0,
        stdout: "",
        stderr: "",
        truncated: false,
        timedOut: false,
        durationMs: 1,
      };
    },
  };

  return { bridge, files, readCalls, writeCalls };
}

/* -------------------------------------------------------------------------- */
/*  Real Valid PNG Generator (No external deps, verifies real Photon WASM!)   */
/* -------------------------------------------------------------------------- */

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]!;
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createSolidRgbaPng(width: number, height: number): Buffer {
  const signature = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowLen = 1 + width * 4;
  const raw = Buffer.alloc(rowLen * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowLen;
    raw[rowStart] = 0; // filter: none
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 4;
      raw[px] = (x * 7) & 0xff;
      raw[px + 1] = (y * 5) & 0xff;
      raw[px + 2] = 180;
      raw[px + 3] = 255;
    }
  }
  const idat = deflateSync(raw);
  return Buffer.concat([
    signature,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", idat),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/* -------------------------------------------------------------------------- */
/*  Tests                                                                     */
/* -------------------------------------------------------------------------- */

describe("Phase 0 R01: VmOperations 8 MiB Truncation Guard & Path Isolation", () => {
  const sessionId = "sess-vm-r01";
  const rootDir = `/sessions/${sessionId}`;

  it("preserves byte-for-byte trailing sentinel on < 8 MiB (7.5 MiB) and exact = 8 MiB files, and hard-refuses 9 MiB with 0 writes", async () => {
    const sentinel75 = `__NAVIS_EOF_SENTINEL_${randomUUID()}__`;
    const sentinel80 = `__NAVIS_EOF_SENTINEL_${randomUUID()}__`;
    const sentinel90 = `__NAVIS_EOF_SENTINEL_${randomUUID()}__`;

    const size75 = Math.floor(7.5 * 1024 * 1024); // 7,864,320 B
    const size80 = 8 * 1024 * 1024; // exact 8,388,608 B
    const size90 = 9 * 1024 * 1024; // 9,437,184 B

    const file75 = `${rootDir}/outputs/file-7.5m.txt`;
    const file80 = `${rootDir}/outputs/file-8.0m.txt`;
    const file90 = `${rootDir}/outputs/file-9.0m.txt`;

    const buf75 = buildSizedTextFileWithSentinel(size75, sentinel75);
    const buf80 = buildSizedTextFileWithSentinel(size80, sentinel80);
    const buf90 = buildSizedTextFileWithSentinel(size90, sentinel90);
    const hash90Before = sha256(buf90);

    const fake = createFakeGuestdBridge({
      [file75]: buf75,
      [file80]: buf80,
      [file90]: buf90,
    });

    const vmOps = createVmOperations({
      bridge: fake.bridge,
      sessionId,
    });

    // Execute through REAL Pi 1.10.0 createEditToolDefinition!
    const editTool = createEditToolDefinition(rootDir, {
      operations: vmOps.editOps,
    });
    const dummyCtx = {} as ExtensionToolContext;

    // 1. < 8 MiB (7.5 MiB): succeeds, trailing sentinel & all remaining bytes byte-for-byte intact
    await editTool.execute(
      "tc-75",
      {
        path: "outputs/file-7.5m.txt",
        edits: [
          {
            oldText: "LINE_1_ORIGINAL_VALUE",
            newText: "LINE_1_EDITED_75_VAL_",
          },
        ],
      },
      undefined,
      undefined,
      dummyCtx,
    );
    const updated75 = fake.files.get(file75)!;
    const expected75 = Buffer.from(
      buf75.toString("utf8").replace("LINE_1_ORIGINAL_VALUE", "LINE_1_EDITED_75_VAL_"),
      "utf8",
    );
    expect(updated75.equals(expected75)).toBe(true);
    expect(updated75.subarray(-sentinel75.length - 2).toString("utf8")).toContain(
      sentinel75,
    );

    // 2. Exact = 8 MiB (8,388,608 B): guestd returns truncated: false, succeeds byte-for-byte intact
    await editTool.execute(
      "tc-80",
      {
        path: "outputs/file-8.0m.txt",
        edits: [
          {
            oldText: "LINE_1_ORIGINAL_VALUE",
            newText: "LINE_1_EDITED_80_VAL_",
          },
        ],
      },
      undefined,
      undefined,
      dummyCtx,
    );
    const updated80 = fake.files.get(file80)!;
    const expected80 = Buffer.from(
      buf80.toString("utf8").replace("LINE_1_ORIGINAL_VALUE", "LINE_1_EDITED_80_VAL_"),
      "utf8",
    );
    expect(updated80.equals(expected80)).toBe(true);
    expect(updated80.subarray(-sentinel80.length - 2).toString("utf8")).toContain(
      sentinel80,
    );

    // 3. 9 MiB (9,437,184 B): guestd returns truncated: true -> hard-refused with 0 vmFsWrite calls!
    const writesBefore90 = fake.writeCalls.length;
    await expect(
      editTool.execute(
        "tc-90",
        {
          path: "outputs/file-9.0m.txt",
          edits: [
            {
              oldText: "LINE_1_ORIGINAL_VALUE",
              newText: "LINE_1_MUST_NOT_WRITE",
            },
          ],
        },
        undefined,
        undefined,
        dummyCtx,
      ),
    ).rejects.toThrow(VmTruncatedEditError);

    expect(fake.writeCalls.length - writesBefore90).toBe(0);
    expect(sha256(fake.files.get(file90)!)).toBe(hash90Before);
  });

  it("isolates Windows drive letters / UNC paths, restores POSIX /sessions/<id>/..., and throws EISDIR on directories", async () => {
    const dirPath = `${rootDir}/outputs/subdir`;
    const filePath = `${rootDir}/outputs/note.md`;
    const diagPath = `${rootDir}/uploads/.context/diag-1.json`;
    const pngPath = `${rootDir}/outputs/sample.png`;
    const secretEnv = `${rootDir}/outputs/.env`;
    const pngBuf = createSolidRgbaPng(4, 4);

    const fake = createFakeGuestdBridge(
      {
        [filePath]: Buffer.from("hello vm\n", "utf8"),
        [diagPath]: Buffer.from('{"cluster":"prod-a"}', "utf8"),
        [pngPath]: pngBuf,
        [secretEnv]: Buffer.from("SECRET=123", "utf8"),
      },
      [dirPath],
    );

    const vmOps = createVmOperations({
      bridge: fake.bridge,
      sessionId,
      mounts: [
        {
          id: "mount-ro-docs",
          hostPath: "E:\\proj\\ro-dir",
          name: "docs",
          vmPath: `${rootDir}/mnt/docs`,
          mode: "ro",
          addedAt: new Date().toISOString(),
        },
      ],
    });

    // Raw input validation rejects Windows drive letters, UNC, and reserved guest mounts
    expect(() => validateRawVmInputPath("C:\\Windows\\System32\\cmd.exe")).toThrow(
      VmPathContainmentError,
    );
    expect(() => validateRawVmInputPath("E:/project/navis/secret")).toThrow(
      VmPathContainmentError,
    );
    expect(() => validateRawVmInputPath("\\\\server\\share\\file.txt")).toThrow(
      VmPathContainmentError,
    );
    expect(() => validateRawVmInputPath("/run/navis/9p/host")).toThrow(
      VmPathContainmentError,
    );
    expect(() => validateRawVmInputPath("/mnt/host/etc/passwd")).toThrow(
      VmPathContainmentError,
    );

    // Windows `path.resolve("/sessions/<id>/...")` produces `E:\sessions\<id>\outputs\note.md` -> restored to POSIX!
    const normalized = normalizeVmOperationPath(
      `E:\\sessions\\${sessionId}\\outputs\\note.md`,
      rootDir,
    );
    expect(normalized).toBe(filePath);
    expect(normalized).not.toMatch(/^[a-zA-Z]:/);

    // Drive paths outside session root MUST be rejected
    expect(() =>
      normalizeVmOperationPath("E:\\other\\file.txt", rootDir),
    ).toThrow(VmPathContainmentError);
    expect(() =>
      normalizeVmOperationPath("/sessions/other-session/outputs/a.md", rootDir),
    ).toThrow(VmPathContainmentError);

    // Real Pi read tool works cleanly with POSIX VM path even on win32!
    const readTool = createReadToolDefinition(rootDir, {
      operations: vmOps.readOps,
    });
    const readResult = await readTool.execute(
      "tc-read",
      { path: "outputs/note.md" },
      undefined,
      undefined,
      {} as ExtensionToolContext,
    );
    expect(readResult.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("hello vm"),
    });
    // Verify bridge NEVER received a Windows drive-letter prefix
    expect(fake.readCalls.every((c) => c.path.startsWith("/sessions/"))).toBe(
      true,
    );

    // Diagnostic snapshot under uploads/.context/*.json is readable, while writes to uploads/ fail EROFS
    const diagBuf = await vmOps.readOps.readFile(`${rootDir}/uploads/.context/diag-1.json`);
    expect(diagBuf.toString("utf8")).toContain("prod-a");
    await expect(
      vmOps.writeOps.writeFile(`${rootDir}/uploads/.context/diag-1.json`, "{}"),
    ).rejects.toThrow(VmPathContainmentError);

    // Read-only mount rejects writes; .env hidden by default hideGlobs
    await expect(
      vmOps.writeOps.writeFile(`${rootDir}/mnt/docs/readme.md`, "x"),
    ).rejects.toThrow(VmPathContainmentError);
    await expect(vmOps.readOps.readFile(secretEnv)).rejects.toThrow(
      VmPathContainmentError,
    );

    // isDir: true throws EISDIR
    await expect(vmOps.readOps.readFile(dirPath)).rejects.toThrow(/EISDIR/);
    await expect(vmOps.editOps.readFile(dirPath)).rejects.toThrow(/EISDIR/);

    // detectImageMimeType reads only 16 bytes
    const readsBeforeMime = fake.readCalls.length;
    const mime = await vmOps.readOps.detectImageMimeType?.(pngPath);
    expect(mime).toBe("image/png");
    expect(fake.readCalls[readsBeforeMime]?.maxBytes).toBe(16);

    // lsOps & findOps filter out hidden files (.env)
    const dirEntries = await vmOps.lsOps.readdir(`${rootDir}/outputs`);
    expect(dirEntries).toContain("note.md");
    expect(dirEntries).not.toContain(".env");

    const found = await vmOps.findOps.glob("*.md", `${rootDir}/outputs`, {
      ignore: [],
      limit: 20,
    });
    expect(found).toEqual(["note.md"]);
  });
});

describe("Phase 0 PDF Pipeline (real pdfjs-dist) & Image Resize (real photon-node WASM)", () => {
  it("inspects page count, extracts anchored text, and processes a synthetic PDF page in < 300ms", async () => {
    const pdfBuf = createMinimalSyntheticPdf(
      "Navis Phase 0 PDF Benchmark Verification",
    );

    // Warm-up load (first pdfjs-dist module init) then measure steady single-page processing
    const firstInspect = await inspectPdfBuffer(pdfBuf);
    expect(firstInspect.pageCount).toBe(1);

    const progressEvents: PdfExtractionProgress[] = [];
    const extracted = await extractPdfText(pdfBuf, {
      pages: "1",
      onProgress: (p) => progressEvents.push(p),
    });

    expect(extracted.pageCount).toBe(1);
    expect(extracted.pages).toHaveLength(1);
    expect(extracted.pages[0]?.pageNumber).toBe(1);
    expect(extracted.pages[0]?.text).toContain(
      "Navis Phase 0 PDF Benchmark Verification",
    );
    expect(extracted.text).toContain("[Page 1]");
    expect(progressEvents.map((e) => e.phase)).toEqual([
      "loading",
      "extracting",
      "done",
    ]);

    // Benchmark assertion: single-page inspection + text extraction strictly < 300ms!
    expect(extracted.durationMs).toBeLessThan(300);
    const secondInspect = await inspectPdfBuffer(pdfBuf);
    expect(secondInspect.durationMs).toBeLessThan(300);

    // Page range parsing edge cases
    expect(parsePdfPageRange("1-3, 5", 10, 20)).toEqual([1, 2, 3, 5]);
    expect(parsePdfPageRange(undefined, 5, 3)).toEqual([1, 2, 3]);
    expect(() => parsePdfPageRange("bad-range", 5)).toThrow();
  });

  it("resizes a real PNG via @earendil-works/pi-coding-agent resizeImage() backed by @silvia-odwyer/photon-node WASM", async () => {
    const pngBuf = createSolidRgbaPng(64, 48);
    const resized = await resizeImage(pngBuf, "image/png", {
      maxWidth: 32,
      maxHeight: 32,
      maxBytes: 1024 * 1024,
    });

    expect(resized).not.toBeNull();
    expect(resized!.wasResized).toBe(true);
    expect(resized!.originalWidth).toBe(64);
    expect(resized!.originalHeight).toBe(48);
    expect(resized!.width).toBeLessThanOrEqual(32);
    expect(resized!.height).toBeLessThanOrEqual(32);
    expect(resized!.data.length).toBeGreaterThan(0);
    expect(resized!.mimeType).toMatch(/^image\/(png|jpeg|webp)$/);
  });
});

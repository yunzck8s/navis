import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  resizeImage,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";

export interface PiSmokeWorkerRequest {
  type: "run";
}

export interface PiSmokeWorkerReport {
  type: "result";
  passed: boolean;
  durationMs: number;
  moduleUrl: string;
  runningFromAsar: boolean;
  envHygiene: {
    passed: boolean;
    noProxy: string;
    hasLoopbackNoProxy: boolean;
    leakedSecretKeys: string[];
  };
  piSession: {
    passed: boolean;
    sessionCreated: boolean;
    extensionErrorCount: number;
    extensionErrors: Array<{ path: string; error: string }>;
    jitiErrors: string[];
    loadedExtensions: string[];
    activeToolNames: string[];
    allToolNames: string[];
    hasCodemodeExtension: boolean;
    hasCodemodeTool: boolean;
    error?: string;
  };
  photonResize: {
    passed: boolean;
    wasResized: boolean;
    originalWidth: number;
    originalHeight: number;
    width: number;
    height: number;
    mimeType: string;
    base64Length: number;
    enoentErrors: string[];
    error?: string;
  };
  errors: string[];
}

const PNG_CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function pngCrc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = PNG_CRC32_TABLE[(crc ^ buf[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(pngCrc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function makeSyntheticPng(width: number, height: number): Uint8Array {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const rowStride = 1 + width * 3;
  const raw = Buffer.alloc(rowStride * height, 0x3b);
  for (let y = 0; y < height; y++) {
    raw[y * rowStride] = 0; // filter None
  }
  const idat = zlib.deflateSync(raw);
  const png = Buffer.concat([
    signature,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", idat),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
  return new Uint8Array(png.buffer, png.byteOffset, png.byteLength);
}

const FORBIDDEN_SECRET_ENV_KEYS = [
  "ANTHROPIC_API_KEY",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "KUBECONFIG",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "NAVIS_PHASE0_SMOKE_SENTINEL_SECRET",
];

async function runSmoke(): Promise<PiSmokeWorkerReport> {
  const startedAt = Date.now();
  const errors: string[] = [];
  const enoentErrors: string[] = [];
  const moduleUrl = import.meta.url;
  const runningFromAsar = moduleUrl.toLowerCase().includes("app.asar");

  // 1. Check R04 minimal worker environment hygiene
  const noProxy = process.env.NO_PROXY ?? process.env.no_proxy ?? "";
  const noProxySet = new Set(
    noProxy
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
  );
  const hasLoopbackNoProxy =
    noProxySet.has("127.0.0.1") &&
    noProxySet.has("localhost") &&
    noProxySet.has("::1");
  const leakedSecretKeys = FORBIDDEN_SECRET_ENV_KEYS.filter(
    (k) => typeof process.env[k] === "string" && process.env[k]!.length > 0,
  );
  const envHygienePassed = hasLoopbackNoProxy && leakedSecretKeys.length === 0;
  if (!envHygienePassed) {
    errors.push(
      `R04 env hygiene failed: hasLoopbackNoProxy=${String(hasLoopbackNoProxy)}, leaked=${leakedSecretKeys.join(",")}`,
    );
  }

  // 2. Real Pi createAgentSession() + R08 disabledBuiltinExtensions
  const piSession: PiSmokeWorkerReport["piSession"] = {
    passed: false,
    sessionCreated: false,
    extensionErrorCount: 0,
    extensionErrors: [],
    jitiErrors: [],
    loadedExtensions: [],
    activeToolNames: [],
    allToolNames: [],
    hasCodemodeExtension: false,
    hasCodemodeTool: false,
  };

  let tempRoot: string | null = null;
  try {
    tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "navis-p0-pi-smoke-"));
    const tempCwd = path.join(tempRoot, "cwd");
    const tempAgentDir = path.join(tempRoot, "agent");
    fs.mkdirSync(tempCwd, { recursive: true });
    fs.mkdirSync(tempAgentDir, { recursive: true });

    const loader = new DefaultResourceLoader({
      cwd: tempCwd,
      agentDir: tempAgentDir,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      disabledBuiltinExtensions: ["codemode", "mcp", "tool-search"],
    });
    await loader.reload();

    const modelRuntime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      allowModelNetwork: false,
      refreshOnCreate: false,
    });

    const { session, extensionsResult } = await createAgentSession({
      cwd: tempCwd,
      agentDir: tempAgentDir,
      modelRuntime,
      resourceLoader: loader,
      sessionManager: SessionManager.inMemory(tempCwd),
      settingsManager: SettingsManager.inMemory({
        compaction: { enabled: false },
      }),
    });

    try {
      piSession.sessionCreated = Boolean(session);
      piSession.extensionErrors = extensionsResult.errors.map((e) => ({
        path: e.path,
        error: e.error,
      }));
      piSession.extensionErrorCount = piSession.extensionErrors.length;
      piSession.jitiErrors = [
        ...extensionsResult.errors.map((e) => `${e.path}: ${e.error}`),
        ...(extensionsResult.warnings ?? []).map(
          (w) => `${w.path}: ${w.warning}`,
        ),
      ].filter((msg) => /jiti/i.test(msg));

      piSession.loadedExtensions = extensionsResult.extensions.map(
        (ext) => ext.path || ext.resolvedPath || ext.sourceInfo?.source || "",
      );
      piSession.activeToolNames = session.getActiveToolNames();
      piSession.allToolNames = session.getAllTools().map((t) => t.name);

      piSession.hasCodemodeExtension = piSession.loadedExtensions.some((name) =>
        /codemode/i.test(name),
      );
      piSession.hasCodemodeTool =
        piSession.activeToolNames.some((name) => /codemode/i.test(name)) ||
        piSession.allToolNames.some((name) => /codemode/i.test(name));

      piSession.passed =
        piSession.sessionCreated &&
        piSession.extensionErrorCount === 0 &&
        piSession.jitiErrors.length === 0 &&
        !piSession.hasCodemodeExtension &&
        !piSession.hasCodemodeTool;

      if (!piSession.passed) {
        errors.push(
          `Pi session check failed: extErrors=${piSession.extensionErrorCount}, jitiErrors=${piSession.jitiErrors.length}, hasCodemodeExt=${String(piSession.hasCodemodeExtension)}, hasCodemodeTool=${String(piSession.hasCodemodeTool)}`,
        );
      }
    } finally {
      session.dispose();
    }
  } catch (err) {
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    piSession.error = msg;
    if (/jiti/i.test(msg)) {
      piSession.jitiErrors.push(msg);
    }
    errors.push(`Pi session exception: ${msg}`);
  } finally {
    if (tempRoot) {
      try {
        fs.rmSync(tempRoot, { recursive: true, force: true });
      } catch {
        // ignore transient cleanup failure on Windows
      }
    }
  }

  // 3. Real resizeImage() on a synthetic 3200x800 PNG via unpacked @silvia-odwyer/photon-node WASM
  const photonResize: PiSmokeWorkerReport["photonResize"] = {
    passed: false,
    wasResized: false,
    originalWidth: 0,
    originalHeight: 0,
    width: 0,
    height: 0,
    mimeType: "",
    base64Length: 0,
    enoentErrors,
  };

  try {
    const pngBytes = makeSyntheticPng(3200, 800);
    const resized = await resizeImage(pngBytes, "image/png");
    if (!resized) {
      photonResize.error =
        "resizeImage() returned null (Photon WASM failed to load or decode)";
      errors.push(photonResize.error);
    } else {
      photonResize.wasResized = resized.wasResized;
      photonResize.originalWidth = resized.originalWidth;
      photonResize.originalHeight = resized.originalHeight;
      photonResize.width = resized.width;
      photonResize.height = resized.height;
      photonResize.mimeType = resized.mimeType;
      photonResize.base64Length = resized.data.length;
      photonResize.passed =
        resized.wasResized === true &&
        resized.originalWidth === 3200 &&
        resized.originalHeight === 800 &&
        resized.width > 0 &&
        resized.width <= 2000 &&
        resized.height > 0 &&
        resized.height <= 500 &&
        resized.data.length > 0 &&
        enoentErrors.length === 0;
      if (!photonResize.passed) {
        errors.push(
          `Photon resize assertion failed: wasResized=${String(resized.wasResized)}, ${resized.originalWidth}x${resized.originalHeight} -> ${resized.width}x${resized.height}`,
        );
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.stack || err.message : String(err);
    if (/ENOENT|photon_rs_bg\.wasm/i.test(msg)) {
      enoentErrors.push(msg);
    }
    photonResize.error = msg;
    errors.push(`Photon resizeImage exception: ${msg}`);
  }

  // Electron utility processes have no DOM. Exercise the actual PDF loader,
  // including its worker module inside the packaged ASAR.
  try {
    const { createMinimalSyntheticPdf, extractPdfText } = await import("./pi/readPdfPipeline.js");
    const result = await extractPdfText(createMinimalSyntheticPdf("Navis PDF smoke"));
    if (result.pageCount !== 1 || !result.text.includes("Navis PDF smoke")) {
      errors.push("PDF text extraction mismatch");
    }
  } catch (err) {
    errors.push(`PDF extraction failed: ${String(err)}`);
  }

  return {
    type: "result",
    passed: envHygienePassed && piSession.passed && photonResize.passed && !errors.length,
    durationMs: Date.now() - startedAt,
    moduleUrl,
    runningFromAsar,
    envHygiene: {
      passed: envHygienePassed,
      noProxy,
      hasLoopbackNoProxy,
      leakedSecretKeys,
    },
    piSession,
    photonResize,
    errors,
  };
}

if (process.parentPort) {
  const port = process.parentPort;
  port.on("message", (evt) => {
    const msg = evt.data as PiSmokeWorkerRequest;
    if (msg?.type === "run") {
      void runSmoke()
        .then((report) => {
          port.postMessage(report);
        })
        .catch((err) => {
          const errorText =
            err instanceof Error ? err.stack || err.message : String(err);
          const fallback: PiSmokeWorkerReport = {
            type: "result",
            passed: false,
            durationMs: 0,
            moduleUrl: import.meta.url,
            runningFromAsar: import.meta.url.toLowerCase().includes("app.asar"),
            envHygiene: {
              passed: false,
              noProxy: "",
              hasLoopbackNoProxy: false,
              leakedSecretKeys: [],
            },
            piSession: {
              passed: false,
              sessionCreated: false,
              extensionErrorCount: 0,
              extensionErrors: [],
              jitiErrors: [],
              loadedExtensions: [],
              activeToolNames: [],
              allToolNames: [],
              hasCodemodeExtension: false,
              hasCodemodeTool: false,
              error: errorText,
            },
            photonResize: {
              passed: false,
              wasResized: false,
              originalWidth: 0,
              originalHeight: 0,
              width: 0,
              height: 0,
              mimeType: "",
              base64Length: 0,
              enoentErrors: [],
            },
            errors: [errorText],
          };
          port.postMessage(fallback);
        });
    }
  });
}

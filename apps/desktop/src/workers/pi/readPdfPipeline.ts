import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";

async function loadPdfJs() {
  // PDF.js treats Electron utility processes as browsers, skipping both its
  // Node geometry bindings and its default worker URL. Resolve the same canvas
  // package as PDF.js, including when npm installs it below pdfjs-dist.
  if (process.type === "utility" && !("DOMMatrix" in globalThis)) {
    const require = createRequire(import.meta.url);
    const pdfRequire = createRequire(require.resolve("pdfjs-dist/legacy/build/pdf.mjs"));
    const { DOMMatrix, ImageData, Path2D } = pdfRequire("@napi-rs/canvas");
    Object.assign(globalThis, { DOMMatrix, ImageData, Path2D });
  }
  const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdf.GlobalWorkerOptions.workerSrc ||= "./pdf.worker.mjs";
  return pdf;
}

export interface PdfInspectionResult {
  pageCount: number;
  title?: string;
  author?: string;
  outlineCount: number;
  durationMs: number;
}

export interface PdfExtractedPage {
  pageNumber: number;
  text: string;
}

export interface PdfTextExtractionResult {
  pageCount: number;
  pages: PdfExtractedPage[];
  text: string;
  durationMs: number;
}

export interface PdfExtractionProgress {
  currentPage: number;
  totalPages: number;
  pageRange: string;
  phase: "loading" | "extracting" | "done";
}

export interface ExtractPdfTextOptions {
  /** Page range string like `"1-3"`, `"2"`, or `"1,3-5"`. Defaults to all pages up to `maxPages`. */
  pages?: string;
  /** Maximum pages to extract in one call. Default: 20. */
  maxPages?: number;
  onProgress?: (progress: PdfExtractionProgress) => void;
}

/**
 * Parses a human page range specification (`"1-3"`, `"2,4-5"`, `"1"`) into sorted,
 * deduplicated 1-based page numbers bounded by `[1, totalPages]` and `maxPages`.
 */
export function parsePdfPageRange(
  spec: string | undefined,
  totalPages: number,
  maxPages = 20,
): number[] {
  if (totalPages <= 0) return [];
  const cap = Math.max(1, maxPages);
  if (!spec || !spec.trim()) {
    const count = Math.min(totalPages, cap);
    return Array.from({ length: count }, (_, idx) => idx + 1);
  }
  const picked = new Set<number>();
  for (const part of spec.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(trimmed);
    if (rangeMatch) {
      const start = Math.max(1, Number(rangeMatch[1]));
      const end = Math.min(totalPages, Number(rangeMatch[2]));
      for (let p = start; p <= end; p++) {
        picked.add(p);
        if (picked.size >= cap) break;
      }
    } else if (/^\d+$/.test(trimmed)) {
      const page = Number(trimmed);
      if (page >= 1 && page <= totalPages) {
        picked.add(page);
      }
    } else {
      throw new Error(`Invalid PDF page range segment: "${trimmed}"`);
    }
    if (picked.size >= cap) break;
  }
  return Array.from(picked).sort((a, b) => a - b);
}

function toUint8ArrayCopy(data: Uint8Array | Buffer): Uint8Array {
  // Always hand pdfjs-dist a detached copy because pdfjs may transfer/detach the underlying buffer.
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return copy;
}

async function openPdfDocument(
  data: Uint8Array | Buffer,
): Promise<PDFDocumentProxy> {
  const { getDocument, VerbosityLevel } = await loadPdfJs();
  const loadingTask = getDocument({
    data: toUint8ArrayCopy(data),
    useWorkerFetch: false,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: VerbosityLevel.ERRORS,
  });
  return loadingTask.promise;
}

function isTextItemWithStr(item: unknown): item is { str: string; hasEOL?: boolean } {
  return (
    item !== null &&
    typeof item === "object" &&
    typeof (item as { str?: unknown }).str === "string"
  );
}

/**
 * Inspects PDF metadata (page count, title/author, outline count) using pure JS `pdfjs-dist`
 * with zero external binaries (`poppler`/`pdftoppm`).
 */
export async function inspectPdfBuffer(
  data: Uint8Array | Buffer,
): Promise<PdfInspectionResult> {
  const start = performance.now();
  const doc = await openPdfDocument(data);
  try {
    const pageCount = doc.numPages;
    const [metadata, outline] = await Promise.all([
      doc.getMetadata().catch(() => null),
      doc.getOutline().catch(() => null),
    ]);
    const info =
      metadata?.info && typeof metadata.info === "object"
        ? (metadata.info as Record<string, unknown>)
        : undefined;
    const title =
      typeof info?.Title === "string" && info.Title.trim().length > 0
        ? info.Title.trim()
        : undefined;
    const author =
      typeof info?.Author === "string" && info.Author.trim().length > 0
        ? info.Author.trim()
        : undefined;
    return {
      pageCount,
      ...(title ? { title } : {}),
      ...(author ? { author } : {}),
      outlineCount: Array.isArray(outline) ? outline.length : 0,
      durationMs: Number((performance.now() - start).toFixed(2)),
    };
  } finally {
    await doc.destroy();
  }
}

/**
 * Extracts anchored `[Page N]` text from a PDF buffer using pure JS `pdfjs-dist`.
 */
export async function extractPdfText(
  data: Uint8Array | Buffer,
  options?: ExtractPdfTextOptions,
): Promise<PdfTextExtractionResult> {
  const start = performance.now();
  const doc = await openPdfDocument(data);
  try {
    const pageCount = doc.numPages;
    const pageNumbers = parsePdfPageRange(
      options?.pages,
      pageCount,
      options?.maxPages ?? 20,
    );
    const rangeLabel =
      pageNumbers.length === 0
        ? ""
        : pageNumbers.length === 1
          ? String(pageNumbers[0])
          : `${pageNumbers[0]}-${pageNumbers[pageNumbers.length - 1]}`;

    options?.onProgress?.({
      currentPage: 0,
      totalPages: pageCount,
      pageRange: rangeLabel,
      phase: "loading",
    });

    const pages: PdfExtractedPage[] = [];
    for (const pageNumber of pageNumbers) {
      const page = await doc.getPage(pageNumber);
      try {
        const textContent = await page.getTextContent();
        const fragments: string[] = [];
        for (const item of textContent.items) {
          if (!isTextItemWithStr(item)) continue;
          fragments.push(item.str);
          fragments.push(item.hasEOL ? "\n" : " ");
        }
        const cleaned = fragments
          .join("")
          .replace(/[ \t]+\n/g, "\n")
          .replace(/\n{3,}/g, "\n\n")
          .trim();
        pages.push({ pageNumber, text: cleaned });
      } finally {
        page.cleanup();
      }
      options?.onProgress?.({
        currentPage: pageNumber,
        totalPages: pageCount,
        pageRange: rangeLabel,
        phase: "extracting",
      });
    }

    options?.onProgress?.({
      currentPage: pageNumbers[pageNumbers.length - 1] ?? 0,
      totalPages: pageCount,
      pageRange: rangeLabel,
      phase: "done",
    });

    const text = pages
      .map((p) => `[Page ${p.pageNumber}]\n${p.text}`)
      .join("\n\n");

    return {
      pageCount,
      pages,
      text,
      durationMs: Number((performance.now() - start).toFixed(2)),
    };
  } finally {
    await doc.destroy();
  }
}

/**
 * Generates a valid minimal single-page synthetic PDF buffer (100% compliant PDF 1.4 with
 * accurate xref byte offsets) for deterministic offline PDF tests & latency benchmarks.
 */
export function createMinimalSyntheticPdf(text: string): Buffer {
  const escaped = text
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
  const streamBody = `BT\n/F1 14 Tf\n72 720 Td\n(${escaped}) Tj\nET\n`;
  const streamByteLen = Buffer.byteLength(streamBody, "utf8");

  const objects: string[] = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n",
    `4 0 obj\n<< /Length ${streamByteLen} >>\nstream\n${streamBody}endstream\nendobj\n`,
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
  ];

  const header = "%PDF-1.4\n";
  const chunks: Buffer[] = [Buffer.from(header, "ascii")];
  const offsets: number[] = [0];
  let offset = Buffer.byteLength(header, "ascii");

  for (const obj of objects) {
    offsets.push(offset);
    const buf = Buffer.from(obj, "utf8");
    chunks.push(buf);
    offset += buf.byteLength;
  }

  const xrefOffset = offset;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref + trailer, "ascii"));
  return Buffer.concat(chunks);
}

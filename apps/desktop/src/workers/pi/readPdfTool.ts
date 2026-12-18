import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  formatAccessError,
  type NavisOperationsBundle,
} from "./executionCore.js";
import { tagControlledTool } from "./piSubagentOrchestrator.js";
import {
  extractPdfText,
  inspectPdfBuffer,
  parsePdfPageRange,
  type PdfExtractionProgress,
} from "./readPdfPipeline.js";
import { SENSITIVE_PATH_PATTERN } from "./toolRiskPolicy.js";
import type { NavisControlledToolDefinition } from "./types.js";

const readPdfParams = Type.Object({
  path: Type.String({
    minLength: 1,
    description:
      "PDF file path inside uploads/ or an authorized mounted directory",
  }),
  mode: Type.Optional(
    Type.Union(
      [Type.Literal("info"), Type.Literal("text"), Type.Literal("pages")],
      {
        description:
          '"info" returns metadata/pageCount; "text" extracts anchored [Page N] text; "pages" renders up to 5 pages as images.',
      },
    ),
  ),
  pages: Type.Optional(
    Type.String({
      description: 'Optional 1-based page range such as "1-5" or "1,3-4".',
    }),
  ),
  max_pages: Type.Optional(
    Type.Number({
      minimum: 1,
      maximum: 20,
      description: "Maximum pages to extract (default 10 for text, 5 for pages).",
    }),
  ),
});

export interface ReadPdfToolDetails {
  progress?: PdfExtractionProgress;
  pageCount?: number;
  mode?: "info" | "text" | "pages";
  durationMs?: number;
}

export interface CreateReadPdfToolOptions {
  operations: NavisOperationsBundle;
  readOnlySession?: boolean;
  /**
   * Optional page rasterizer (e.g. Main Chromium offscreen canvas renderer) returning
   * PNG ImageContent blocks for `mode: "pages"`. When omitted, `mode: "pages"` falls
   * back gracefully to anchored text extraction.
   */
  renderPdfPages?: (params: {
    pdfPath: string;
    buffer: Buffer;
    pageNumbers: number[];
    signal?: AbortSignal;
  }) => Promise<ImageContent[]>;
}

export function createReadPdfToolDefinition(
  opts: CreateReadPdfToolOptions,
): NavisControlledToolDefinition {
  const { operations, readOnlySession } = opts;

  const def = defineTool({
    name: "read_pdf",
    label: "Read PDF",
    description:
      "Inspect PDF metadata (mode='info'), extract anchored [Page N] text (mode='text'), or view rasterized PDF pages as images (mode='pages') from uploads/ or authorized mounts.",
    promptSnippet: "Read PDF documents (metadata, text by page range, or page images)",
    parameters: readPdfParams,
    annotations: {
      readOnlyHint: true,
    },
    prepareArguments: (rawArgs) => {
      const args = (rawArgs ?? {}) as Record<string, unknown>;
      if (operations.mode === "vm" && typeof args.path === "string") {
        operations.validateRawInputPath(args.path);
      }
      return args as {
        path: string;
        mode?: "info" | "text" | "pages";
        pages?: string;
        max_pages?: number;
      };
    },
    execute: async (_toolCallId, params, signal, onUpdate) => {
      if (readOnlySession && SENSITIVE_PATH_PATTERN.test(params.path)) {
        throw new Error(
          `只读会话禁止读取敏感路径 PDF：${params.path}`,
        );
      }
      signal?.throwIfAborted();

      let buffer: Buffer;
      let truncated = false;
      let sizeBytes = 0;
      try {
        const res = await operations.readFileBytes(params.path);
        buffer = res.buffer;
        truncated = res.truncated;
        sizeBytes = res.sizeBytes;
      } catch (err) {
        throw new Error(formatAccessError(err));
      }

      if (truncated) {
        throw new Error(
          `拒绝解析截断的 PDF 文件：${params.path} (${sizeBytes} 字节超过单次读取上限)`,
        );
      }

      const mode = params.mode ?? "text";

      if (mode === "info") {
        const info = await inspectPdfBuffer(buffer);
        const progress: PdfExtractionProgress = {
          currentPage: info.pageCount,
          totalPages: info.pageCount,
          pageRange: info.pageCount > 0 ? `1-${info.pageCount}` : "",
          phase: "done",
        };
        onUpdate?.({
          content: [
            {
              type: "text",
              text: `PDF 元数据已读取（共 ${info.pageCount} 页）`,
            },
          ],
          details: { progress, pageCount: info.pageCount, mode: "info", durationMs: info.durationMs },
        });
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  path: params.path,
                  sizeBytes,
                  pageCount: info.pageCount,
                  title: info.title,
                  author: info.author,
                  outlineCount: info.outlineCount,
                },
                null,
                2,
              ),
            },
          ],
          details: {
            pageCount: info.pageCount,
            mode: "info",
            durationMs: info.durationMs,
          },
        };
      }

      if (mode === "pages" && opts.renderPdfPages) {
        const info = await inspectPdfBuffer(buffer);
        const pageCap = Math.min(5, Math.max(1, params.max_pages ?? 5));
        const pageNumbers = parsePdfPageRange(
          params.pages,
          info.pageCount,
          pageCap,
        );
        const rangeLabel =
          pageNumbers.length === 0
            ? ""
            : pageNumbers.length === 1
              ? String(pageNumbers[0])
              : `${pageNumbers[0]}-${pageNumbers[pageNumbers.length - 1]}`;

        onUpdate?.({
          content: [
            {
              type: "text",
              text: `正在渲染第 ${rangeLabel || "1"} 页 / ${info.pageCount}`,
            },
          ],
          details: {
            progress: {
              currentPage: pageNumbers[0] ?? 1,
              totalPages: info.pageCount,
              pageRange: rangeLabel,
              phase: "loading",
            },
            pageCount: info.pageCount,
            mode: "pages",
          },
        });

        const images = await opts.renderPdfPages({
          pdfPath: params.path,
          buffer,
          pageNumbers,
          signal,
        });

        const doneProgress: PdfExtractionProgress = {
          currentPage: pageNumbers[pageNumbers.length - 1] ?? 0,
          totalPages: info.pageCount,
          pageRange: rangeLabel,
          phase: "done",
        };
        onUpdate?.({
          content: [
            {
              type: "text",
              text: `已完成渲染第 ${rangeLabel} 页 / ${info.pageCount}`,
            },
          ],
          details: {
            progress: doneProgress,
            pageCount: info.pageCount,
            mode: "pages",
          },
        });

        const blocks: Array<TextContent | ImageContent> = [
          {
            type: "text",
            text: `Rendered ${images.length} page image(s) (${rangeLabel}) of ${params.path} (${info.pageCount} total pages).`,
          },
          ...images,
        ];
        return {
          content: blocks,
          details: {
            progress: doneProgress,
            pageCount: info.pageCount,
            mode: "pages",
          },
        };
      }

      // Default: mode === "text" (or fallback when rasterizer unavailable)
      const maxPages = Math.min(
        mode === "pages" ? 5 : 20,
        Math.max(1, params.max_pages ?? (mode === "pages" ? 5 : 10)),
      );
      const extracted = await extractPdfText(buffer, {
        pages: params.pages,
        maxPages,
        onProgress: (progress) => {
          onUpdate?.({
            content: [
              {
                type: "text",
                text:
                  progress.phase === "loading"
                    ? `正在加载 PDF（共 ${progress.totalPages} 页）`
                    : progress.phase === "done"
                      ? `已读取第 ${progress.pageRange || progress.currentPage} 页 / ${progress.totalPages}`
                      : `正在阅读第 ${progress.currentPage} 页 / ${progress.totalPages}`,
              },
            ],
            details: {
              progress,
              pageCount: progress.totalPages,
              mode,
            },
          });
        },
      });

      const header = `[PDF: ${params.path} | totalPages=${extracted.pageCount} | extractedPages=${extracted.pages.map((p) => p.pageNumber).join(",") || "none"}]`;
      const body = extracted.text || "(No extractable text found in requested pages)";
      return {
        content: [{ type: "text", text: `${header}\n\n${body}` }],
        details: {
          pageCount: extracted.pageCount,
          mode,
          durationMs: extracted.durationMs,
        },
      };
    },
  });

  return tagControlledTool(def, operations.mode);
}

import { Check, ChevronDown, Columns2, Copy, FileCode2, Rows3, ShieldAlert } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import { cn } from "../../lib/utils";
import { NavisIcon } from "../ui/NavisIcon";

export interface DiffHunkInput {
  oldText: string;
  newText: string;
  label?: string;
  oldStart?: number;
  newStart?: number;
}

export interface InlineDiffSegment {
  text: string;
  changed: boolean;
}

export interface DiffLine {
  type: "context" | "add" | "del";
  oldLine?: number;
  newLine?: number;
  text: string;
  segments?: InlineDiffSegment[];
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
  added: number;
  removed: number;
}

export interface ParsedFileDiff {
  filePath: string;
  hunks: DiffHunk[];
  added: number;
  removed: number;
  rawDiff: string;
}

/**
 * Splits a single line into word/punctuation/whitespace tokens for intra-line highlighting.
 */
function tokenizeInline(line: string): string[] {
  return line.match(/([A-Za-z0-9_$]+|\s+|[^\w\s])/g) ?? (line ? [line] : []);
}

/**
 * Computes word-level inline diff segments for an adjacent del/add line pair.
 */
export function computeInlineDiff(
  oldLine: string,
  newLine: string,
): { oldSegments: InlineDiffSegment[]; newSegments: InlineDiffSegment[] } {
  if (oldLine === newLine) {
    return {
      oldSegments: [{ text: oldLine, changed: false }],
      newSegments: [{ text: newLine, changed: false }],
    };
  }
  const a = tokenizeInline(oldLine);
  const b = tokenizeInline(newLine);
  // Keep intra-line diff bounded for very long minified lines
  if (a.length * b.length > 40_000) {
    return {
      oldSegments: [{ text: oldLine, changed: true }],
      newSegments: [{ text: newLine, changed: true }],
    };
  }

  let prefix = 0;
  const minLen = Math.min(a.length, b.length);
  while (prefix < minLen && a[prefix] === b[prefix]) prefix += 1;

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const oldSegments: InlineDiffSegment[] = [];
  const newSegments: InlineDiffSegment[] = [];

  if (prefix > 0) {
    const pre = a.slice(0, prefix).join("");
    oldSegments.push({ text: pre, changed: false });
    newSegments.push({ text: pre, changed: false });
  }
  const midA = a.slice(prefix, a.length - suffix).join("");
  const midB = b.slice(prefix, b.length - suffix).join("");
  if (midA) oldSegments.push({ text: midA, changed: true });
  if (midB) newSegments.push({ text: midB, changed: true });
  if (suffix > 0) {
    const suf = a.slice(a.length - suffix).join("");
    oldSegments.push({ text: suf, changed: false });
    newSegments.push({ text: suf, changed: false });
  }
  return { oldSegments, newSegments };
}

/**
 * Myers O((N+M)D) line-level shortest edit script algorithm.
 * Falls back gracefully on huge unrelated blocks (> 1200 edits) to protect UI frame budget.
 */
export function computeMyersLineDiff(
  oldLines: string[],
  newLines: string[],
  oldStart = 1,
  newStart = 1,
): DiffLine[] {
  const n = oldLines.length;
  const m = newLines.length;
  if (n === 0 && m === 0) return [];
  if (n === 0) {
    return newLines.map((text, idx) => ({
      type: "add" as const,
      newLine: newStart + idx,
      text,
    }));
  }
  if (m === 0) {
    return oldLines.map((text, idx) => ({
      type: "del" as const,
      oldLine: oldStart + idx,
      text,
    }));
  }

  // Strip common prefix/suffix first to accelerate typical edits
  let pre = 0;
  const minLen = Math.min(n, m);
  while (pre < minLen && oldLines[pre] === newLines[pre]) pre += 1;

  let suf = 0;
  while (
    suf < minLen - pre &&
    oldLines[n - 1 - suf] === newLines[m - 1 - suf]
  ) {
    suf += 1;
  }

  const midOld = oldLines.slice(pre, n - suf);
  const midNew = newLines.slice(pre, m - suf);
  const midN = midOld.length;
  const midM = midNew.length;
  const maxD = Math.min(midN + midM, 1200);
  const offset = maxD;

  let midOps: Array<{ type: "context" | "add" | "del"; text: string }> | null =
    null;

  if (midN === 0 && midM === 0) {
    midOps = [];
  } else if (midN + midM <= 2400) {
    const v = new Int32Array(2 * maxD + 1);
    const trace: Int32Array[] = [];
    let foundD = -1;

    for (let d = 0; d <= maxD; d += 1) {
      trace.push(v.slice());
      for (let k = -d; k <= d; k += 2) {
        let x: number;
        if (k === -d || (k !== d && v[k - 1 + offset] < v[k + 1 + offset])) {
          x = v[k + 1 + offset];
        } else {
          x = v[k - 1 + offset] + 1;
        }
        let y = x - k;
        while (x < midN && y < midM && midOld[x] === midNew[y]) {
          x += 1;
          y += 1;
        }
        v[k + offset] = x;
        if (x >= midN && y >= midM) {
          foundD = d;
          break;
        }
      }
      if (foundD !== -1) break;
    }

    if (foundD !== -1) {
      const reversed: Array<{ type: "context" | "add" | "del"; text: string }> =
        [];
      let x = midN;
      let y = midM;
      for (let d = foundD; d > 0; d -= 1) {
        const prevV = trace[d];
        const k = x - y;
        let prevK: number;
        if (
          k === -d ||
          (k !== d && prevV[k - 1 + offset] < prevV[k + 1 + offset])
        ) {
          prevK = k + 1;
        } else {
          prevK = k - 1;
        }
        const prevX = prevV[prevK + offset];
        const prevY = prevX - prevK;

        while (x > prevX && y > prevY) {
          reversed.push({ type: "context", text: midOld[x - 1] });
          x -= 1;
          y -= 1;
        }
        if (x === prevX) {
          reversed.push({ type: "add", text: midNew[y - 1] });
          y -= 1;
        } else {
          reversed.push({ type: "del", text: midOld[x - 1] });
          x -= 1;
        }
      }
      while (x > 0 && y > 0) {
        reversed.push({ type: "context", text: midOld[x - 1] });
        x -= 1;
        y -= 1;
      }
      reversed.reverse();
      midOps = reversed;
    }
  }

  if (!midOps) {
    midOps = [
      ...midOld.map((text) => ({ type: "del" as const, text })),
      ...midNew.map((text) => ({ type: "add" as const, text })),
    ];
  }

  const result: DiffLine[] = [];
  let curOld = oldStart;
  let curNew = newStart;

  for (let i = 0; i < pre; i += 1) {
    result.push({
      type: "context",
      oldLine: curOld++,
      newLine: curNew++,
      text: oldLines[i],
    });
  }
  for (const op of midOps) {
    if (op.type === "context") {
      result.push({
        type: "context",
        oldLine: curOld++,
        newLine: curNew++,
        text: op.text,
      });
    } else if (op.type === "del") {
      result.push({
        type: "del",
        oldLine: curOld++,
        text: op.text,
      });
    } else {
      result.push({
        type: "add",
        newLine: curNew++,
        text: op.text,
      });
    }
  }
  for (let i = n - suf; i < n; i += 1) {
    result.push({
      type: "context",
      oldLine: curOld++,
      newLine: curNew++,
      text: oldLines[i],
    });
  }

  return attachInlineHighlights(result);
}

function attachInlineHighlights(lines: DiffLine[]): DiffLine[] {
  const out = lines.map((line) => ({ ...line }));
  let i = 0;
  while (i < out.length) {
    if (out[i].type !== "del") {
      i += 1;
      continue;
    }
    const delStart = i;
    while (i < out.length && out[i].type === "del") i += 1;
    const delEnd = i;
    const addStart = i;
    while (i < out.length && out[i].type === "add") i += 1;
    const addEnd = i;

    const pairs = Math.min(delEnd - delStart, addEnd - addStart);
    for (let p = 0; p < pairs; p += 1) {
      const delLine = out[delStart + p];
      const addLine = out[addStart + p];
      const { oldSegments, newSegments } = computeInlineDiff(
        delLine.text,
        addLine.text,
      );
      delLine.segments = oldSegments;
      addLine.segments = newSegments;
    }
  }
  return out;
}

export function buildHunksFromEditInputs(hunks: DiffHunkInput[]): DiffHunk[] {
  return hunks.map((hunk, idx) => {
    const oldLines = hunk.oldText === "" ? [] : hunk.oldText.split(/\r?\n/);
    const newLines = hunk.newText === "" ? [] : hunk.newText.split(/\r?\n/);
    const oldStart = hunk.oldStart ?? 1;
    const newStart = hunk.newStart ?? 1;
    const lines = computeMyersLineDiff(oldLines, newLines, oldStart, newStart);
    let added = 0;
    let removed = 0;
    for (const line of lines) {
      if (line.type === "add") added += 1;
      else if (line.type === "del") removed += 1;
    }
    const header =
      hunk.label ??
      (hunks.length > 1
        ? `@@ 变更 ${idx + 1}/${hunks.length} · L${oldStart} @@`
        : `@@ -${oldStart},${oldLines.length} +${newStart},${newLines.length} @@`);
    return { header, oldStart, newStart, lines, added, removed };
  });
}

export function parseUnifiedDiff(raw: string): DiffHunk[] {
  const rawLines = raw.split(/\r?\n/);
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let oldCursor = 1;
  let newCursor = 1;

  const startHunk = (
    prev: DiffHunk | null,
    header: string,
    oldStart: number,
    newStart: number,
  ): DiffHunk => {
    if (prev) {
      prev.lines = attachInlineHighlights(prev.lines);
      hunks.push(prev);
    }
    oldCursor = oldStart;
    newCursor = newStart;
    return {
      header,
      oldStart,
      newStart,
      lines: [],
      added: 0,
      removed: 0,
    };
  };

  for (const rawLine of rawLines) {
    if (
      rawLine.startsWith("diff --git ") ||
      rawLine.startsWith("index ") ||
      rawLine.startsWith("--- ") ||
      rawLine.startsWith("+++ ") ||
      rawLine.startsWith("new file mode") ||
      rawLine.startsWith("deleted file mode")
    ) {
      continue;
    }
    const hunkMatch = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@(.*)$/.exec(
      rawLine,
    );
    if (hunkMatch) {
      current = startHunk(
        current,
        rawLine,
        Number.parseInt(hunkMatch[1], 10),
        Number.parseInt(hunkMatch[2], 10),
      );
      continue;
    }
    if (rawLine.startsWith("\\ No newline")) continue;

    if (!current) {
      if (!rawLine) continue;
      current = startHunk(current, "@@ -1 +1 @@", 1, 1);
    }

    if (rawLine.startsWith("+")) {
      current.lines.push({
        type: "add",
        newLine: newCursor++,
        text: rawLine.slice(1),
      });
      current.added += 1;
    } else if (rawLine.startsWith("-")) {
      current.lines.push({
        type: "del",
        oldLine: oldCursor++,
        text: rawLine.slice(1),
      });
      current.removed += 1;
    } else {
      const content = rawLine.startsWith(" ") ? rawLine.slice(1) : rawLine;
      current.lines.push({
        type: "context",
        oldLine: oldCursor++,
        newLine: newCursor++,
        text: content,
      });
    }
  }

  if (current) {
    current.lines = attachInlineHighlights(current.lines);
    hunks.push(current);
  }
  return hunks;
}

export function parseMultiFileUnifiedDiff(raw: string): ParsedFileDiff[] {
  if (!raw.trim()) return [];
  const lines = raw.split(/\r?\n/);
  const chunks: Array<{ filePath: string; lines: string[] }> = [];
  let active: { filePath: string; lines: string[] } | null = null;

  for (const line of lines) {
    const gitHeader = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
    if (gitHeader) {
      active = { filePath: gitHeader[2], lines: [line] };
      chunks.push(active);
      continue;
    }
    if (!active && line.startsWith("+++ ")) {
      const target = line
        .slice(4)
        .trim()
        .replace(/^b\//, "")
        .replace(/^dryrun\//, "");
      active = { filePath: target || "变更文件", lines: [line] };
      chunks.push(active);
      continue;
    }
    if (active) {
      if (
        active.filePath === "变更文件" &&
        line.startsWith("+++ ")
      ) {
        active.filePath =
          line
            .slice(4)
            .trim()
            .replace(/^b\//, "")
            .replace(/^dryrun\//, "") || active.filePath;
      }
      active.lines.push(line);
    } else {
      active = { filePath: "工作区差异", lines: [line] };
      chunks.push(active);
    }
  }

  return chunks.map((chunk) => {
    const rawDiff = chunk.lines.join("\n");
    const hunks = parseUnifiedDiff(rawDiff);
    const added = hunks.reduce((sum, h) => sum + h.added, 0);
    const removed = hunks.reduce((sum, h) => sum + h.removed, 0);
    return {
      filePath: chunk.filePath,
      hunks,
      added,
      removed,
      rawDiff,
    };
  });
}

export function countDiffStats(
  source: DiffHunkInput[] | string,
): { added: number; removed: number; hunkCount: number } {
  const hunks =
    typeof source === "string"
      ? parseUnifiedDiff(source)
      : buildHunksFromEditInputs(source);
  return {
    added: hunks.reduce((sum, h) => sum + h.added, 0),
    removed: hunks.reduce((sum, h) => sum + h.removed, 0),
    hunkCount: hunks.length,
  };
}

export function isTruncatedEditRefusal(output?: string): boolean {
  if (!output) return false;
  return (
    /VM_EDIT_TRUNCATED_READ/i.test(output) ||
    (/拒绝编辑/.test(output) && /(截断|上限|8 MiB)/.test(output)) ||
    /truncated.*edit|refus.*truncated/i.test(output)
  );
}

interface CollapsedChunk {
  kind: "lines";
  lines: DiffLine[];
}
interface GapChunk {
  kind: "gap";
  gapKey: string;
  lines: DiffLine[];
}

function partitionContextGaps(
  lines: DiffLine[],
  hunkIdx: number,
  contextRadius = 3,
): Array<CollapsedChunk | GapChunk> {
  const changedIndices: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].type !== "context") changedIndices.push(i);
  }
  if (changedIndices.length === 0 || lines.length <= contextRadius * 2 + 4) {
    return [{ kind: "lines", lines }];
  }

  const visible = new Uint8Array(lines.length);
  for (const idx of changedIndices) {
    const start = Math.max(0, idx - contextRadius);
    const end = Math.min(lines.length - 1, idx + contextRadius);
    for (let j = start; j <= end; j += 1) visible[j] = 1;
  }

  const chunks: Array<CollapsedChunk | GapChunk> = [];
  let i = 0;
  while (i < lines.length) {
    if (visible[i]) {
      const start = i;
      while (i < lines.length && visible[i]) i += 1;
      chunks.push({ kind: "lines", lines: lines.slice(start, i) });
    } else {
      const start = i;
      while (i < lines.length && !visible[i]) i += 1;
      const hidden = lines.slice(start, i);
      if (hidden.length <= 2) {
        chunks.push({ kind: "lines", lines: hidden });
      } else {
        chunks.push({
          kind: "gap",
          gapKey: `${hunkIdx}:${start}`,
          lines: hidden,
        });
      }
    }
  }
  return chunks;
}

function renderSegments(line: DiffLine) {
  if (!line.segments || line.segments.length === 0) {
    return line.text || " ";
  }
  const highlightBg =
    line.type === "add"
      ? "color-mix(in srgb, var(--sem-success) 26%, transparent)"
      : "color-mix(in srgb, var(--sem-danger) 26%, transparent)";
  return line.segments.map((seg, idx) =>
    seg.changed ? (
      <mark
        key={idx}
        className="rounded-[2px] bg-transparent px-0 text-inherit"
        style={{ backgroundColor: highlightBg }}
      >
        {seg.text}
      </mark>
    ) : (
      <span key={idx}>{seg.text}</span>
    ),
  );
}

interface SplitRow {
  left?: DiffLine;
  right?: DiffLine;
}

function buildSplitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.type === "context") {
      rows.push({ left: line, right: line });
      i += 1;
      continue;
    }
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i].type === "del") {
      dels.push(lines[i]);
      i += 1;
    }
    while (i < lines.length && lines[i].type === "add") {
      adds.push(lines[i]);
      i += 1;
    }
    const count = Math.max(dels.length, adds.length);
    for (let k = 0; k < count; k += 1) {
      rows.push({ left: dels[k], right: adds[k] });
    }
  }
  return rows;
}

export interface UnifiedDiffViewProps {
  filePath?: string;
  hunks?: DiffHunkInput[];
  unifiedDiff?: string;
  defaultMode?: "unified" | "split";
  compact?: boolean;
  maxHeight?: number;
  copyText?: string;
  truncatedRefusalMessage?: string;
  onOpenFile?: (filePath: string) => void;
  headerExtra?: ReactNode;
  className?: string;
}

export function UnifiedDiffView({
  filePath,
  hunks: hunkInputs,
  unifiedDiff,
  defaultMode = "unified",
  compact = false,
  maxHeight = 360,
  copyText,
  truncatedRefusalMessage,
  onOpenFile,
  headerExtra,
  className,
}: UnifiedDiffViewProps) {
  const [mode, setMode] = useState<"unified" | "split">(defaultMode);
  const [expandedGaps, setExpandedGaps] = useState<Record<string, boolean>>({});
  const [expandedHeight, setExpandedHeight] = useState(false);
  const [copied, setCopied] = useState(false);

  const computedHunks = useMemo<DiffHunk[]>(() => {
    if (hunkInputs && hunkInputs.length > 0) {
      return buildHunksFromEditInputs(hunkInputs);
    }
    if (unifiedDiff) {
      return parseUnifiedDiff(unifiedDiff);
    }
    return [];
  }, [hunkInputs, unifiedDiff]);

  const totals = useMemo(() => {
    let added = 0;
    let removed = 0;
    let totalLines = 0;
    for (const hunk of computedHunks) {
      added += hunk.added;
      removed += hunk.removed;
      totalLines += hunk.lines.length;
    }
    return { added, removed, totalLines };
  }, [computedHunks]);

  const fallbackCopyText = useMemo(() => {
    if (copyText !== undefined) return copyText;
    if (unifiedDiff) return unifiedDiff;
    return computedHunks
      .map((h) =>
        [
          h.header,
          ...h.lines.map((l) =>
            `${l.type === "add" ? "+" : l.type === "del" ? "-" : " "}${l.text}`,
          ),
        ].join("\n"),
      )
      .join("\n");
  }, [copyText, unifiedDiff, computedHunks]);

  return (
    <div
      data-testid="unified-diff-view"
      data-diff-mode={mode}
      className={cn(
        "overflow-hidden rounded-[10px] border font-mono text-[11.5px] select-text",
        className,
      )}
      style={{
        backgroundColor: "var(--bg-code)",
        borderColor: "var(--border-hairline)",
      }}
    >
      {/* Header bar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-2.5 py-1.5"
        style={{
          backgroundColor: "var(--bg-surface-2)",
          borderColor: "var(--border-hairline)",
        }}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <NavisIcon
            icon={FileCode2}
            scale="xs"
            style={{ color: "var(--accent)" }}
          />
          {filePath && onOpenFile ? (
            <button
              type="button"
              onClick={() => onOpenFile(filePath)}
              className="truncate text-left font-mono text-[11.5px] font-medium hover:underline"
              style={{ color: "var(--ink-primary)" }}
              title={filePath}
            >
              {filePath}
            </button>
          ) : (
            <span
              className="truncate font-mono text-[11.5px] font-medium"
              style={{ color: "var(--ink-primary)" }}
              title={filePath}
            >
              {filePath || "文件变更"}
            </span>
          )}

          {computedHunks.length > 1 && (
            <span
              data-testid="diff-hunk-count"
              className="shrink-0 rounded px-1.5 py-0.5 font-sans text-[10px] font-medium"
              style={{
                backgroundColor: "var(--accent-soft)",
                color: "var(--accent)",
              }}
            >
              {computedHunks.length} 处变更
            </span>
          )}

          <span
            data-testid="diff-stats"
            className="inline-flex shrink-0 items-center gap-1 font-mono text-[10.5px] font-medium tabular-nums"
          >
            <span style={{ color: "var(--sem-success)" }}>+{totals.added}</span>
            <span style={{ color: "var(--sem-danger)" }}>-{totals.removed}</span>
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {headerExtra}
          {!compact && (
            <div
              className="inline-flex rounded-md p-0.5 font-sans text-[10px]"
              style={{ backgroundColor: "var(--bg-hover)" }}
            >
              <button
                type="button"
                data-testid="diff-mode-unified"
                onClick={() => setMode("unified")}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium transition-colors"
                style={
                  mode === "unified"
                    ? {
                        backgroundColor: "var(--bg-elevated)",
                        color: "var(--ink-primary)",
                      }
                    : { color: "var(--ink-tertiary)" }
                }
              >
                <NavisIcon icon={Rows3} scale="xs" />
                <span>Unified</span>
              </button>
              <button
                type="button"
                data-testid="diff-mode-split"
                onClick={() => setMode("split")}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium transition-colors"
                style={
                  mode === "split"
                    ? {
                        backgroundColor: "var(--bg-elevated)",
                        color: "var(--ink-primary)",
                      }
                    : { color: "var(--ink-tertiary)" }
                }
              >
                <NavisIcon icon={Columns2} scale="xs" />
                <span>Split</span>
              </button>
            </div>
          )}

          {fallbackCopyText && (
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(fallbackCopyText);
                setCopied(true);
                setTimeout(() => setCopied(false), 1400);
              }}
              className="cds-ghost-btn inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-sans text-[10.5px]"
              title="复制变更内容"
            >
              {copied ? (
                <Check className="size-3" />
              ) : (
                <Copy className="size-3" />
              )}
              <span>{copied ? "已复制" : "复制"}</span>
            </button>
          )}
        </div>
      </div>

      {/* Truncated-edit refusal callout (R01) */}
      {truncatedRefusalMessage && (
        <div
          role="alert"
          data-testid="truncated-edit-refusal"
          className="flex items-start gap-2 border-b px-3 py-2 font-sans text-[11.5px] leading-relaxed"
          style={{
            backgroundColor: "var(--sem-danger-soft)",
            borderColor: "var(--sem-danger-border)",
            color: "var(--sem-danger)",
          }}
        >
          <NavisIcon icon={ShieldAlert} scale="sm" className="mt-0.5 shrink-0" />
          <div className="min-w-0">
            <div className="font-semibold">
              截断保护已拒绝编辑 · 原文件未被修改
            </div>
            <div className="mt-0.5 opacity-90">{truncatedRefusalMessage}</div>
          </div>
        </div>
      )}

      {/* Diff body */}
      {computedHunks.length === 0 ? (
        <div
          className="px-3 py-4 text-center font-sans text-[11.5px]"
          style={{ color: "var(--ink-tertiary)" }}
        >
          暂无行级差异
        </div>
      ) : (
        <div
          className="overflow-auto"
          style={{
            maxHeight: expandedHeight ? undefined : `${maxHeight}px`,
          }}
        >
          {computedHunks.map((hunk, hunkIdx) => {
            const chunks = partitionContextGaps(hunk.lines, hunkIdx);
            return (
              <div
                key={`${hunk.header}-${hunkIdx}`}
                data-testid={`diff-hunk-${hunkIdx}`}
                className={cn(hunkIdx > 0 && "border-t")}
                style={
                  hunkIdx > 0
                    ? { borderColor: "var(--border-hairline)" }
                    : undefined
                }
              >
                <div
                  className="px-2.5 py-1 font-mono text-[10.5px] select-none"
                  style={{
                    backgroundColor: "var(--accent-soft)",
                    color: "var(--accent)",
                  }}
                >
                  {hunk.header}
                </div>

                {chunks.map((chunk, chunkIdx) => {
                  if (chunk.kind === "gap" && !expandedGaps[chunk.gapKey]) {
                    return (
                      <button
                        key={chunk.gapKey}
                        type="button"
                        onClick={() =>
                          setExpandedGaps((prev) => ({
                            ...prev,
                            [chunk.gapKey]: true,
                          }))
                        }
                        className="flex w-full items-center justify-center gap-1 border-y py-1 font-sans text-[10.5px] transition-colors hover:bg-[var(--bg-hover)]"
                        style={{
                          borderColor: "var(--border-hairline)",
                          color: "var(--ink-tertiary)",
                        }}
                      >
                        <ChevronDown className="size-3" />
                        <span>
                          展开中间 {chunk.lines.length} 行未变更上下文
                        </span>
                      </button>
                    );
                  }

                  const visibleLines = chunk.lines;
                  if (mode === "split") {
                    const splitRows = buildSplitRows(visibleLines);
                    return (
                      <div key={chunkIdx} className="divide-y divide-transparent">
                        {splitRows.map((row, rowIdx) => (
                          <div
                            key={rowIdx}
                            className="grid grid-cols-2 divide-x"
                            style={{ borderColor: "var(--border-hairline)" }}
                          >
                            <div
                              className="flex min-w-0 items-baseline px-1.5 py-0.5 leading-5"
                              style={
                                row.left?.type === "del"
                                  ? {
                                      backgroundColor: "var(--diff-del-bg)",
                                      color: "var(--sem-danger)",
                                    }
                                  : { color: "var(--ink-secondary)" }
                              }
                            >
                              <span
                                className="w-8 shrink-0 pr-2 text-right text-[10px] tabular-nums select-none"
                                style={{ color: "var(--ink-muted)" }}
                              >
                                {row.left?.oldLine ?? ""}
                              </span>
                              <span className="w-3 shrink-0 select-none">
                                {row.left?.type === "del" ? "-" : " "}
                              </span>
                              <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">
                                {row.left ? renderSegments(row.left) : ""}
                              </span>
                            </div>
                            <div
                              className="flex min-w-0 items-baseline px-1.5 py-0.5 leading-5"
                              style={
                                row.right?.type === "add"
                                  ? {
                                      backgroundColor: "var(--diff-add-bg)",
                                      color: "var(--sem-success)",
                                    }
                                  : { color: "var(--ink-secondary)" }
                              }
                            >
                              <span
                                className="w-8 shrink-0 pr-2 text-right text-[10px] tabular-nums select-none"
                                style={{ color: "var(--ink-muted)" }}
                              >
                                {row.right?.newLine ?? ""}
                              </span>
                              <span className="w-3 shrink-0 select-none">
                                {row.right?.type === "add" ? "+" : " "}
                              </span>
                              <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">
                                {row.right ? renderSegments(row.right) : ""}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    );
                  }

                  return (
                    <div key={chunkIdx}>
                      {visibleLines.map((line, lineIdx) => {
                        const isAdd = line.type === "add";
                        const isDel = line.type === "del";
                        return (
                          <div
                            key={lineIdx}
                            className="flex min-w-0 items-baseline px-2 py-0.5 leading-5"
                            style={
                              isAdd
                                ? {
                                    backgroundColor: "var(--diff-add-bg)",
                                    color: "var(--sem-success)",
                                  }
                                : isDel
                                  ? {
                                      backgroundColor: "var(--diff-del-bg)",
                                      color: "var(--sem-danger)",
                                    }
                                  : { color: "var(--ink-secondary)" }
                            }
                          >
                            <span
                              className="w-8 shrink-0 pr-1.5 text-right text-[10px] tabular-nums select-none"
                              style={{ color: "var(--ink-muted)" }}
                            >
                              {line.oldLine ?? ""}
                            </span>
                            <span
                              className="w-8 shrink-0 pr-2 text-right text-[10px] tabular-nums select-none"
                              style={{ color: "var(--ink-muted)" }}
                            >
                              {line.newLine ?? ""}
                            </span>
                            <span className="w-3.5 shrink-0 select-none font-semibold">
                              {isAdd ? "+" : isDel ? "-" : " "}
                            </span>
                            <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">
                              {renderSegments(line)}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}

      {totals.totalLines > 18 && (
        <div
          className="flex items-center justify-end border-t px-2.5 py-1 font-sans text-[10.5px]"
          style={{
            backgroundColor: "var(--bg-surface-2)",
            borderColor: "var(--border-hairline)",
          }}
        >
          <button
            type="button"
            onClick={() => setExpandedHeight((v) => !v)}
            className="cds-ghost-btn rounded px-2 py-0.5 font-medium"
            style={{ color: "var(--accent)" }}
          >
            {expandedHeight ? "收起视窗高度" : "展开完整 Diff"}
          </button>
        </div>
      )}
    </div>
  );
}

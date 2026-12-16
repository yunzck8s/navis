import type { TimelineEntry } from "@navis/ipc-contract";

/**
 * Verbatim port of Claude Desktop `19.9903.1.0` client-side narration classifier
 * (`cbf222ddf-C6zpKCzm.js`: `HK`, `$b`, `I_`, `xZ`, `ZV` + `ce7768a40-DwwDtEJi.js`:
 * `eW5`, `ESm`, `sPE`, `c5X`, `wNH`, `j5A`, `psN`, `EVF`, `fqB`, `q42`).
 */

export interface TextShapeFeatures {
  n_chars: number;
  n_words: number;
  n_newlines: number;
  has_bullets: number;
  has_heading: number;
  has_table: number;
  has_link: number;
  ends_with_question: number;
  ends_with_colon: number;
  starts_with_continuation: number;
  first_word_is_verb_ing: number;
}

export interface TurnContextFeatures extends TextShapeFeatures {
  idx_text_in_turn: number;
  n_tool_uses_before_in_turn: number;
  n_tools_since_last_text: number;
  is_first_text_in_turn: number;
  followed_by_tool_call: number;
  preceded_by_thinking: number;
}

export const NARRATION_FEATURE_ORDER: ReadonlyArray<keyof TurnContextFeatures> = [
  "n_chars",
  "n_words",
  "n_newlines",
  "has_bullets",
  "has_heading",
  "has_table",
  "has_link",
  "ends_with_question",
  "ends_with_colon",
  "starts_with_continuation",
  "first_word_is_verb_ing",
  "idx_text_in_turn",
  "n_tool_uses_before_in_turn",
  "n_tools_since_last_text",
  "is_first_text_in_turn",
  "followed_by_tool_call",
  "preceded_by_thinking",
];

// HK + bias (-1.514097381) from cbf222ddf-C6zpKCzm.js
export const NARRATION_WEIGHTS: readonly number[] = [
  0.006273624402,
  0.04421705616,
  0.03531167091,
  -0.3287409688,
  0.1867342745,
  0.6502882289,
  0.1787022302,
  8.042401405,
  -0.212852254,
  -1.262987667,
  0.5455506411,
  -0.1113416225,
  -0.03838911645,
  -0.02745894198,
  1.448036856,
  -0.4459215506,
  0.5659085774,
];

export const NARRATION_BIAS = -1.514097381;

export function scoreNarrationFeatures(
  features: Partial<TurnContextFeatures>,
): number {
  let logit = NARRATION_BIAS;
  for (let i = 0; i < NARRATION_FEATURE_ORDER.length; i++) {
    const key = NARRATION_FEATURE_ORDER[i];
    logit += (features[key] ?? 0) * NARRATION_WEIGHTS[i];
  }
  return 1 / (1 + Math.exp(-logit));
}

function isHanCodePoint(cp: number): boolean {
  return (
    (cp >= 19968 && cp <= 40959) ||
    (cp >= 13312 && cp <= 19903) ||
    (cp >= 12293 && cp <= 12295) ||
    (cp >= 63744 && cp <= 64255) ||
    (cp >= 131072 && cp <= 262143)
  );
}

function isKanaCodePoint(cp: number): boolean {
  return (
    (cp >= 12353 && cp <= 12543) ||
    (cp >= 12784 && cp <= 12799) ||
    (cp >= 65381 && cp <= 65439)
  );
}

function isHangulCodePoint(cp: number): boolean {
  return cp >= 44032 && cp <= 55203;
}

function isThaiOrKhmerCodePoint(cp: number): boolean {
  return (cp >= 3584 && cp <= 4095) || (cp >= 6016 && cp <= 6143);
}

function countWeightedCharsAndWords(
  text: string,
  whitespaceWordCount: number,
): { n_chars: number; n_words: number } {
  let n = text.length;
  let r = 6 * whitespaceWordCount;
  if (/[\u0e00-\u0fff\u1780-\u17ff\u3000-\uffff]/.test(text)) {
    for (let i = 0; i < text.length; i++) {
      const cp = text.codePointAt(i);
      if (cp === undefined) continue;
      if (cp > 65535) i++;
      if (isHanCodePoint(cp)) {
        n += cp > 65535 ? 2 : 3;
        r += 4;
      } else if (isKanaCodePoint(cp)) {
        n += 1;
        r += 2;
      } else if (isHangulCodePoint(cp)) {
        n += 1;
        r += 1;
      } else if (isThaiOrKhmerCodePoint(cp)) {
        r += 1;
      }
    }
  }
  return { n_chars: n, n_words: r / 6 };
}

const CJK_CONTINUATION_PREFIXES =
  "まず.次に.次は.それから.そして.では.それでは.じゃあ.さて.よし.続いて.さっそく.首先.然后.然後.接着.接著.接下来.接下來.现在.現在我.現在讓.現在來.让我.讓我.我先.我来.我來.好的，.好的,.好，.好,.另外，.另外,.那么.那麼".split(
    ".",
  );

const CJK_CONTINUATION_EXCLUSIONS = [
  "まずい、",
  "まずい。",
  "まずい！",
  "まずいで",
  "まずいな",
  "まずまず",
  "まず間違いな",
  "ではなく",
  "现在的",
  "我先前",
];

export function startsWithCjkContinuation(trimmed: string): boolean {
  if (!trimmed) return false;
  return (
    trimmed.charCodeAt(0) >= 12288 &&
    ((CJK_CONTINUATION_PREFIXES.some((p) => trimmed.startsWith(p)) &&
      !CJK_CONTINUATION_EXCLUSIONS.some((x) => trimmed.startsWith(x))) ||
      CJK_CONTINUATION_PREFIXES.some(
        (p) => p.length > trimmed.length && p.startsWith(trimmed),
      ))
  );
}

function countLineFeeds(text: string): number {
  let lines = 1;
  let pos = text.indexOf("\n");
  while (pos !== -1) {
    lines++;
    pos = text.indexOf("\n", pos + 1);
  }
  return lines;
}

export function extractTextShapeFeatures(text: string): TextShapeFeatures {
  const lines = text.split("\n");
  const trimmed = text.trim();
  const countLines = (re: RegExp) => lines.filter((l) => re.test(l)).length;
  const wordRegex = /\S+/g;
  let wordCount = 0;
  while (wordRegex.test(text)) wordCount++;
  const { n_chars, n_words } = countWeightedCharsAndWords(text, wordCount);

  const hasBullets = +(countLines(/^\s*([-*\u2022]|\d+[.)])\s/) > 0);
  const hasHeading = +(countLines(/^#{1,4}\s/) > 0);
  const hasTable = +(countLines(/\|.*\|/) > 1);
  const hasLink = +/https?:\/\//.test(trimmed);
  const endsWithQuestion = +/[?\uFF1F\u061F]$/.test(trimmed);
  const endsWithColon = +/:$/.test(trimmed);
  let startsWithContinuation =
    +/^(now|next|let me|let's|i'll|i will|first|then|ok|okay|alright|checking|looking|running|trying|good|great|perfect|interesting|hmm|wait|actually|time to|going to|starting|continuing|proceeding|before|after that|also|and|so)\b/i.test(
      trimmed,
    );
  const firstWordIsVerbIng = +/^\w+ing\b/i.test(trimmed);

  if (!hasBullets && !hasTable && startsWithCjkContinuation(trimmed)) {
    startsWithContinuation = 1;
  }

  return {
    n_chars,
    n_words,
    n_newlines: countLineFeeds(text) - 1,
    has_bullets: hasBullets,
    has_heading: hasHeading,
    has_table: hasTable,
    has_link: hasLink,
    ends_with_question: endsWithQuestion,
    ends_with_colon: endsWithColon,
    starts_with_continuation: startsWithContinuation,
    first_word_is_verb_ing: firstWordIsVerbIng,
  };
}

function utf8ByteLenAtMost(text: string, maxBytes: number): boolean {
  let total = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    total += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
    if (total > maxBytes) return false;
  }
  return true;
}

export function buildTailFloorShape(
  text: string,
  shape: TextShapeFeatures,
): TextShapeFeatures {
  const trimmed = text.trim();
  const next: TextShapeFeatures = {
    ...shape,
    ends_with_colon: 1,
    ends_with_question: 0,
    has_bullets: 1,
  };
  if (utf8ByteLenAtMost(trimmed, 11)) {
    next.starts_with_continuation = 1;
  }
  if (/^\w*$/.test(trimmed)) {
    next.first_word_is_verb_ing = 0;
  }
  return next;
}

/**
 * Claude Desktop `ZV` / `GAc`: detects telephone/reference numbers so short
 * text instructing the user to call a number is never collapsed into steps.
 */
export function hasNumberToCall(text: string): boolean {
  const normalized = text
    .replace(/(?![0-9])\p{Nd}/gu, "0")
    .replace(/[\u00a0\u2007\u2009\u202f\u3000]/g, " ")
    .replace(/[\u2010-\u2015\u2212\uff0d]/g, "-");
  return /(?:^|[^A-Za-z\d$\u20AC\u00A3\u00A5.,]|(?:^|\D)[.,])(?:\d{2,4}(?:\.\d{2,4}){2,4}|\d\.\d{3}\.\d{3}\.\d{4}|\d\d(?:[ -]\d\d){2,4}|\d[- ]\d[- ]\d|\d{5,15}|(?:[013-9]\d|2[1-9])\d\d|\d{3})(?:$|[^A-Za-z\d%.,]|[.,](?:$|\D))/.test(
    normalized,
  );
}

type EventClass = "run" | "groupable" | "transparent" | "blocking";

interface NormalizedEvent {
  kind: "thinking" | "tool_use" | "text" | "transparent" | "blocking";
  eventClass: EventClass;
  entryId?: string;
  text?: string;
  toolName?: string;
}

function toNormalizedEvents(entries: TimelineEntry[]): NormalizedEvent[] {
  return entries.map((entry) => {
    switch (entry.kind) {
      case "session_init":
        return { kind: "transparent", eventClass: "transparent" };
      case "thinking":
        return entry.text.trim()
          ? { kind: "thinking", eventClass: "groupable" }
          : { kind: "transparent", eventClass: "transparent" };
      case "tool":
        return {
          kind: "tool_use",
          eventClass: "groupable",
          toolName: entry.toolName,
        };
      case "subagent":
        return {
          kind: "tool_use",
          eventClass: "groupable",
          toolName: "Task",
        };
      case "text":
        return entry.text.trim()
          ? {
              kind: "text",
              eventClass: "run",
              entryId: entry.id,
              text: entry.text,
            }
          : {
              kind: "transparent",
              eventClass: "transparent",
              entryId: entry.id,
              text: entry.text,
            };
      default:
        return { kind: "blocking", eventClass: "blocking" };
    }
  });
}

function findLeadingTextIndex(events: NormalizedEvent[]): number | undefined {
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.eventClass === "run") return i;
    const isExemptTool =
      ev.kind === "tool_use" && Boolean(ev.toolName?.startsWith("mcp__skills__"));
    if (
      ev.eventClass !== "transparent" &&
      ev.kind !== "thinking" &&
      !isExemptTool
    ) {
      return undefined;
    }
  }
  return undefined;
}

export interface NarrationClassification {
  foldableIds: Set<string>;
  pendingIds: Set<string>;
  scores: Map<string, number>;
}

/**
 * Classifies text blocks inside a single assistant turn into:
 * - `foldableIds`: short continuation narration folded into `TurnStatusGroup`
 * - `pendingIds`: tentative tail text while streaming (`pendingFold` / `pendingProseAfter`)
 * - `scores`: logistic regression scores in [0, 1] (`>= 0.5` -> show)
 */
export function classifyTurnNarration(
  entries: TimelineEntry[],
  opts: { isStreaming: boolean; earlyShown?: boolean; compactLead?: boolean },
): NarrationClassification {
  const earlyShown = opts.earlyShown ?? true;
  const events = toNormalizedEvents(entries);
  const decided = new Map<number, TurnContextFeatures>();
  let tailFloor: { index: number; features: TurnContextFeatures } | undefined;

  let toolsBefore = 0;
  let toolsSinceLastText = 0;
  let textIdx = -1;

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.kind === "tool_use") {
      toolsBefore++;
      toolsSinceLastText++;
      continue;
    }
    if (ev.kind !== "text") continue;

    textIdx++;
    let nextDecidingKind: "tool_use" | "text" | undefined;
    for (let j = i + 1; j < events.length && !nextDecidingKind; j++) {
      const k = events[j].kind;
      if (k === "tool_use" || k === "text") {
        nextDecidingKind = k;
      }
    }

    if (nextDecidingKind || (opts.isStreaming && earlyShown)) {
      const text = ev.text ?? "";
      const shape = extractTextShapeFeatures(text);
      const context = {
        idx_text_in_turn: textIdx,
        is_first_text_in_turn: +(textIdx === 0),
        n_tool_uses_before_in_turn: toolsBefore,
        n_tools_since_last_text: toolsSinceLastText,
        followed_by_tool_call: nextDecidingKind === "text" ? 0 : 1,
        preceded_by_thinking: +(i > 0 && events[i - 1].kind === "thinking"),
      };
      if (nextDecidingKind) {
        decided.set(i, { ...shape, ...context });
      } else {
        tailFloor = {
          index: i,
          features: { ...buildTailFloorShape(text, shape), ...context },
        };
      }
    }
    toolsSinceLastText = 0;
  }

  const scoreByIdx = new Map<number, number>();
  const scores = new Map<string, number>();
  for (const [idx, feat] of decided.entries()) {
    const s = scoreNarrationFeatures(feat);
    scoreByIdx.set(idx, s);
    const id = events[idx].entryId;
    if (id) scores.set(id, s);
  }

  const earlyShownTailIdx =
    tailFloor !== undefined &&
    !(scoreNarrationFeatures(tailFloor.features) < 0.5)
      ? tailFloor.index
      : undefined;

  // Keep the opening narration visible until there is a final answer.
  const compact = opts.compactLead && !opts.isStreaming && events.at(-1)?.eventClass === "run";
  const leadingTextIdx = compact ? undefined : findLeadingTextIndex(events);

  const foldableIdx = new Set<number>();
  const pendingIdx = new Set<number>();

  interface SpanRun {
    indices: number[];
    rawChars: number;
    folded: boolean;
    kept: boolean;
  }

  const runs: SpanRun[] = [];
  let cursor = 0;
  while (cursor < events.length) {
    if (events[cursor].eventClass !== "run") {
      cursor++;
      continue;
    }
    const indices: number[] = [];
    let hasShow = false;
    let hasUndecided = false;
    let scan = cursor;
    let follower: "groupable" | "blocking" | "end" = "end";

    while (scan < events.length) {
      const cls = events[scan].eventClass;
      if (cls === "run") {
        indices.push(scan);
        const s = scoreByIdx.get(scan);
        const verdict: "show" | "hide" | "undecided" =
          s === undefined
            ? scan === earlyShownTailIdx
              ? "show"
              : "undecided"
            : s < 0.5
              ? "hide"
              : "show";
        if (verdict === "undecided") hasUndecided = true;
        else if (verdict === "show") hasShow = true;
        scan++;
      } else if (cls === "transparent") {
        scan++;
      } else {
        follower = cls;
        break;
      }
    }

    const allHide = !hasShow && !hasUndecided;
    let folded = false;
    if (allHide && follower === "groupable") {
      for (const idx of indices) foldableIdx.add(idx);
      folded = true;
    } else if (
      opts.isStreaming &&
      ((follower === "end" && allHide) ||
        (hasUndecided &&
          !hasShow &&
          (follower === "end" || follower === "groupable")))
    ) {
      for (const idx of indices) pendingIdx.add(idx);
    }

    let rawChars = 0;
    let kept = indices.some((idx) => idx === leadingTextIdx);
    for (const idx of indices) {
      const txt = events[idx].text ?? "";
      rawChars += txt.length;
      if (!kept && folded && hasNumberToCall(txt)) {
        kept = true;
      }
    }

    runs.push({ indices, rawChars, folded, kept });
    cursor = scan;
  }

  if (!opts.isStreaming && foldableIdx.size > 0 && runs.every((r) => r.folded)) {
    let best: SpanRun | undefined;
    for (const r of runs) {
      if (!best || r.rawChars >= best.rawChars) {
        best = r;
      }
    }
    if (best) {
      for (const idx of best.indices) foldableIdx.delete(idx);
    }
  }

  for (const r of runs) {
    if (r.kept) {
      for (const idx of r.indices) foldableIdx.delete(idx);
    }
  }

  const foldableIds = new Set<string>();
  for (const idx of foldableIdx) {
    const id = events[idx].entryId;
    if (id) foldableIds.add(id);
  }

  const pendingIds = new Set<string>();
  for (const idx of pendingIdx) {
    const id = events[idx].entryId;
    if (id) pendingIds.add(id);
  }

  return { foldableIds, pendingIds, scores };
}

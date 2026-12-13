import fs from "node:fs";
import path from "node:path";
import type { TranscriptSearchHit } from "@navis/ipc-contract";
import type {
  SearchWorkerInboundMessage,
  SearchWorkerOutboundMessage,
} from "./workerMessages.js";

function extractSnippet(text: string, lowerQuery: string): string | null {
  const idx = text.toLowerCase().indexOf(lowerQuery);
  if (idx === -1) return null;
  const start = Math.max(0, idx - 48);
  const end = Math.min(text.length, idx + lowerQuery.length + 72);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < text.length ? "…" : "";
  return `${prefix}${text.slice(start, end).replace(/\s+/g, " ")}${suffix}`;
}

export function searchSessionTranscripts(
  sessionsDir: string,
  query: string,
  limit: number,
  sessionTitles: Record<string, string>,
): TranscriptSearchHit[] {
  const lowerQuery = query.trim().toLowerCase();
  if (!lowerQuery || !fs.existsSync(sessionsDir)) {
    return [];
  }

  const hits: TranscriptSearchHit[] = [];
  const entries = fs.readdirSync(sessionsDir, { withFileTypes: true });

  for (const dirent of entries) {
    if (!dirent.isDirectory()) continue;
    const sessionId = dirent.name;
    const transcriptFile = path.join(sessionsDir, sessionId, "transcript.jsonl");
    if (!fs.existsSync(transcriptFile)) continue;

    let raw: string;
    try {
      raw = fs.readFileSync(transcriptFile, "utf8");
    } catch {
      continue;
    }

    const lines = raw.split(/\r?\n/);
    for (const line of lines) {
      if (!line.trim()) continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }

      const candidateText =
        typeof parsed.text === "string"
          ? parsed.text
          : typeof parsed.output === "string"
            ? parsed.output
            : typeof parsed.message === "string"
              ? parsed.message
              : typeof parsed.summary === "string"
                ? parsed.summary
                : "";

      if (!candidateText) continue;
      const snippet = extractSnippet(candidateText, lowerQuery);
      if (!snippet) continue;

      hits.push({
        sessionId,
        sessionTitle: sessionTitles[sessionId] || sessionId,
        snippet,
        timestamp:
          typeof parsed.timestamp === "string"
            ? parsed.timestamp
            : new Date().toISOString(),
        kind: typeof parsed.kind === "string" ? parsed.kind : "text",
      });

      if (hits.length >= limit) {
        return hits;
      }
    }
  }

  return hits.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

if (process.parentPort) {
  process.parentPort.on("message", (evt) => {
    const msg = evt.data as SearchWorkerInboundMessage;
    if (msg.type === "search") {
      const hits = searchSessionTranscripts(
        msg.sessionsDir,
        msg.query,
        msg.limit,
        msg.sessionTitles,
      );
      const reply: SearchWorkerOutboundMessage = {
        type: "search_result",
        requestId: msg.requestId,
        hits,
      };
      process.parentPort.postMessage(reply);
    }
  });
  process.parentPort.postMessage({ type: "ready" } satisfies SearchWorkerOutboundMessage);
}

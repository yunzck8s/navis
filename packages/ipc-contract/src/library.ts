import { z } from "zod";
import type { TimelineEntry } from "./schemas.js";
import type { InvestigationRun } from "./agentRuns.js";

export function memorySources(entries: TimelineEntry[], runs: InvestigationRun[] = []): Array<{ id: string; text: string }> {
  const sources: Array<{ id: string; text: string }> = [];
  for (const run of runs) {
    for (const task of run.tasks) {
      if (task.status === "done" && task.summary.trim()) {
        sources.push({ id: run.runId + ":" + task.taskId, text: task.summary });
      }
    }
  }
  let completed = false;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry.kind === "turn_done") {
      completed = !entry.isError && (!entry.status || entry.status === "completed");
    } else if (entry.kind === "user" || entry.kind === "error") {
      completed = false;
    } else if (entry.kind === "text" && completed && !entry.streaming && entry.text.trim()) {
      sources.push({ id: entry.id, text: entry.text });
    } else if (entry.kind === "subagent" && entry.status === "done" && !entry.incomplete &&
      !entry.truncated && entry.summary?.trim()) {
      sources.push({ id: entry.id, text: entry.summary });
    }
  }
  return sources;
}

export const LibrarySkillId = z.string().max(63).regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/);
export interface LibrarySkill {
  id: string;
  description: string;
  digest: string;
  enabled: boolean;
  source: string;
  documents: number;
  importedAt: string;
}
export interface LibraryPreview extends LibrarySkill {
  ticket: string;
  text: string;
}
export const LibrarySkillChange = z.discriminatedUnion("op", [
  z.object({ op: z.literal("import"), ticket: z.string().uuid() }).strict(),
  z.object({ op: z.literal("toggle"), id: LibrarySkillId, enabled: z.boolean() }).strict(),
  z.object({ op: z.literal("remove"), id: LibrarySkillId }).strict(),
]);

const sessionId = z.string().min(1).max(128);
const scopeId = z.string().uuid();
const fact = z.string().trim().min(1).max(600);
const record = { sessionId, scopeId, id: z.string().uuid(), version: z.number().int().positive() };
export const MemoryChange = z.discriminatedUnion("op", [
  z.object({ op: z.literal("list"), sessionId }).strict(),
  z.object({ op: z.literal("approved"), sessionId }).strict(),
  z.object({ op: z.literal("enable"), sessionId, enabled: z.boolean() }).strict(),
  z.object({ op: z.literal("createProject"), sessionId, name: z.string().trim().min(1).max(60) }).strict(),
  z.object({ op: z.literal("bind"), sessionId, projectId: scopeId.nullable() }).strict(),
  z.object({ op: z.literal("propose"), sessionId, scopeId, entryId: z.string().min(1).max(160), text: fact }).strict(),
  z.object({ op: z.literal("approve"), ...record, text: fact }).strict(),
  z.object({ op: z.literal("revoke"), ...record }).strict(),
  z.object({ op: z.literal("delete"), ...record }).strict(),
  z.object({ op: z.literal("clear"), sessionId, scopeId }).strict(),
]);
export const MemorySelection = z.object({
  sessionId, scopeId,
  records: z.array(z.object({ id: record.id, version: record.version }).strict()).min(1).max(3),
}).strict();
export const MemoryFact = z.object({
  id: record.id, version: record.version, text: fact, sessionId,
  entryId: z.string().max(160),
  state: z.enum(["candidate", "approved", "revoked"]),
  createdAt: z.string().datetime(), updatedAt: z.string().datetime(), expiresAt: z.string().datetime(),
}).strict();
export interface MemoryView {
  enabled: boolean;
  projects: Array<{ id: string; name: string }>;
  projectId: string | null;
  scopeId: string;
  facts: Array<z.infer<typeof MemoryFact> & { expired: boolean }>;
}
export interface LibraryApi {
  listSkills(): Promise<LibrarySkill[]>;
  previewSkill(source?: "modern-web-guidance"): Promise<LibraryPreview | null>;
  changeSkill(change: z.infer<typeof LibrarySkillChange>): Promise<LibrarySkill[]>;
  memory(change: z.infer<typeof MemoryChange>): Promise<MemoryView>;
  selectMemory(selection: z.infer<typeof MemorySelection>): Promise<string>;
}

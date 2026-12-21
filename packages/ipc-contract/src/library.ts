import { z } from "zod";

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

export interface LibraryApi {
  listSkills(): Promise<LibrarySkill[]>;
  previewSkill(source?: "modern-web-guidance"): Promise<LibraryPreview | null>;
  changeSkill(change: z.infer<typeof LibrarySkillChange>): Promise<LibrarySkill[]>;
}

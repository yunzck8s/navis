import { z } from "zod";

const id = z.string().regex(/^[a-z][a-z0-9.-]{0,62}$/);
const uuid = z.string().uuid();
export const InvestigationProfileSchema = z
  .object({
    id,
    baseRole: z.enum(["Explore", "Review", "Plan"]),
    skills: z.array(id).max(4).default([]),
    capabilities: z
      .array(z.enum(["resources", "events", "pod-logs", "evidence-read"]))
      .min(1)
      .max(4),
    maxSteps: z.number().int().min(1).max(25).default(12),
    instructions: z.string().trim().min(1).max(4096),
  })
  .strict();
export type InvestigationProfile = z.infer<typeof InvestigationProfileSchema>;

const node = z
  .object({
    id,
    agent: id,
    dependsOn: z.array(id).max(7),
    join: z.enum(["all-success", "all-settled"]).optional(),
    minSuccessful: z.number().int().min(1).max(7).optional(),
    modelProfileId: z.string().min(1).max(128).optional(),
  })
  .strict();
export const InvestigationGraphSchema = z
  .object({
    schemaVersion: z.literal(1),
    id,
    mode: z.literal("read-only"),
    maxParallel: z.number().int().min(1).max(4),
    maxAttempts: z.number().int().min(1).max(12),
    deadlineSeconds: z.number().int().min(10).max(900),
    nodes: z.array(node).min(1).max(8),
  })
  .strict()
  .superRefine((graph, ctx) => {
    const seen = new Set<string>();
    for (const n of graph.nodes) {
      if (
        (!n.dependsOn.length && n.join === "all-settled") ||
        seen.has(n.id) ||
        new Set(n.dependsOn).size !== n.dependsOn.length ||
        n.dependsOn.some((d) => !seen.has(d)) ||
        (n.minSuccessful !== undefined &&
          (n.join !== "all-settled" || n.minSuccessful > n.dependsOn.length))
      ) {
        ctx.addIssue({ code: "custom", message: "节点须唯一并按依赖顺序排列，汇合条件必须可满足" });
      }
      seen.add(n.id);
    }
    if (seen.size > graph.maxAttempts) ctx.addIssue({ code: "custom", message: "执行预算不足" });
  });
export type InvestigationGraph = z.infer<typeof InvestigationGraphSchema>;
export const investigation502: InvestigationGraph = {
  schemaVersion: 1,
  id: "ops.http-502",
  mode: "read-only",
  maxParallel: 3,
  maxAttempts: 4,
  deadlineSeconds: 600,
  nodes: [
    { id: "pods", agent: "ops.cluster", dependsOn: [] },
    { id: "logs", agent: "ops.log-analyst", dependsOn: [] },
    { id: "net", agent: "ops.network", dependsOn: [] },
    {
      id: "verify",
      agent: "ops.oracle",
      dependsOn: ["pods", "logs", "net"],
      join: "all-settled",
      minSuccessful: 2,
    },
  ],
};

export const InvestigationInputSchema = z
  .object({
    sessionId: z.string().min(1).max(128),
    clusterId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .regex(/^[\w.:-]+$/),
    namespace: z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/),
    prompt: z.string().trim().min(1).max(4096),
    background: z.boolean(),
    graph: InvestigationGraphSchema,
  })
  .strict();
export type InvestigationInput = z.infer<typeof InvestigationInputSchema>;
const start = InvestigationInputSchema;
const sessionId = start.shape.sessionId;
const control = {
  sessionId,
  runId: uuid,
  commandId: uuid,
  revision: z.number().int().nonnegative(),
};
export const AgentRunCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("catalog") }).strict(),
  z.object({ action: z.literal("save-template"), graph: InvestigationGraphSchema }).strict(),
  z.object({ action: z.literal("remove-template"), id }).strict(),
  z.object({ action: z.literal("import"), markdown: z.string().max(8192) }).strict(),
  z.object({ action: z.literal("remove"), id }).strict(),
  z.object({ action: z.literal("list"), sessionId }).strict(),
  z.object({ action: z.literal("preview"), input: start }).strict(),
  z
    .object({
      action: z.literal("start"),
      input: start,
      commandId: uuid,
      digest: z.string().length(64),
    })
    .strict(),
  z.object({ action: z.literal("stop"), ...control, taskId: uuid.optional() }).strict(),
  z
    .object({
      action: z.literal("steer"),
      ...control,
      taskId: uuid,
      text: z.string().trim().min(1).max(1024),
    })
    .strict(),
  z.object({ action: z.literal("claim"), ...control }).strict(),
  z
    .object({
      action: z.literal("evidence"),
      sessionId,
      runId: uuid,
      taskId: uuid,
      ref: z.string().max(80),
    })
    .strict(),
]);
export type AgentRunCommand = z.infer<typeof AgentRunCommandSchema>;
export type InvestigationStatus =
  | "queued"
  | "starting"
  | "running"
  | "stopping"
  | "done"
  | "truncated"
  | "stopped"
  | "error"
  | "interrupted"
  | "skipped";
export interface InvestigationTask {
  nodeId: string;
  taskId: string;
  attemptId: string;
  agent: string;
  status: InvestigationStatus;
  profileId: string;
  model: string;
  summary: string;
  tokens: number;
  costUsd?: number;
  toolCount: number;
  evidenceRefs: string[];
  startedAt?: number;
  endedAt?: number;
  seq: number;
  instruction?: string;
}
export interface InvestigationRun {
  schemaVersion: 1;
  runId: string;
  revision: number;
  input: InvestigationInput;
  originLeafId: string | null;
  digest: string;
  createdAt: number;
  deadline: number;
  tasks: InvestigationTask[];
  claimed?: boolean;
}
const managedIdentity = { sessionId, commandId: uuid };
export const ManagedToolRequestSchema = z.discriminatedUnion("action", [
  z.object({ ...managedIdentity, action: z.literal("search"), query: z.string().trim().min(1).max(256) }).strict(),
  z.object({ ...managedIdentity, action: z.literal("diagnose") }).strict(),
  z.object({ ...managedIdentity, action: z.literal("cancel") }).strict(),
]);
export type ManagedToolRequest = z.infer<typeof ManagedToolRequestSchema>;
export type ManagedToolResult = { text?: string; cancelled?: boolean };

export interface AgentRunResponse {
  builtinIds?: string[];
  templates?: InvestigationGraph[];
  connectors?: { id: string; available: boolean; reason: string }[];
  profiles?: InvestigationProfile[];
  runs?: InvestigationRun[];
  runId?: string;
  digest?: string;
  text?: string;
}
export function activeInvestigation(status: InvestigationStatus) {
  return (
    status === "queued" || status === "starting" || status === "running" || status === "stopping"
  );
}

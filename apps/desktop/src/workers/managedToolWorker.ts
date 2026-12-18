import { z } from "zod";
import { runGuest } from "./managedIsolation.js";
import { type GuestJob, verifiedGuest } from "../shared/managedGuests.js";

const results = z
  .object({
    results: z
      .array(
        z
          .object({
            title: z.string().max(180),
            url: z.string().url().startsWith("https://").max(1024),
            snippet: z.string().max(500),
          })
          .strict(),
      )
      .max(5),
  })
  .strict();

export async function evaluateJob(job: GuestJob) {
  const result = await runGuest(job);
  if (job.action === "search") {
    const rows = results.parse(result).results;
    return (
      rows
        .map((r, i) => [String(i + 1) + ". " + r.title, r.url, r.snippet].join("\n"))
        .join("\n\n") || "没有匹配的公开资料。"
    );
  }
  if (typeof result !== "string" || !result.trim()) throw new Error("无效的诊断结果");
  const { diagnoseTypes } = await import("./managedDiagnostics.js");
  return [result, diagnoseTypes(job.name, job.text)].filter(Boolean).join("\n\n");
}

// The trusted utility process accepts exactly one job and has no bridge to
// the model, session store, credential vault, browser or user MCP servers.
if (process.parentPort) {
  const port = process.parentPort;
  port.once("message", async (event) => {
    try {
      const { job, commandId, digest } = event.data as {
        job: GuestJob;
        commandId: string;
        digest: string;
      };
      if (verifiedGuest(job.action).digest !== digest) throw new Error("模块已变化");
      const text = await evaluateJob(job);
      port.postMessage({ commandId, digest, text });
    } catch {
      port.postMessage({ error: true });
    }
  });
}

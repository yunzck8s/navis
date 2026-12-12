import { openStream } from "@/lib/ws-client";

/** Mirrors internal/harness.Event. */
export interface HarnessEvent {
  kind: "session" | "text_delta" | "text" | "thinking" | "tool_call" | "tool_result" | "done" | "error";
  harness?: string;
  text?: string;
  model?: string;
  sessionId?: string;
  mcpStatus?: string;
  toolId?: string;
  tool?: string;
  input?: unknown;
  output?: string;
  isError?: boolean;
  durationMs?: number;
  costUsd?: number;
}

/** Runs one harness turn over /ws/ai. Returns a cancel function (closes the socket → backend kills the CLI). */
export async function runTurn(
  harness: string,
  profileId: string,
  prompt: string,
  onEvent: (e: HarnessEvent) => void,
  onEnd: () => void,
) {
  const ws = await openStream("/ws/ai");
  ws.onopen = () => ws.send(JSON.stringify({ harness, profileId, prompt }));
  ws.onmessage = (e) => onEvent(JSON.parse(e.data as string));
  ws.onclose = () => onEnd();
  return () => ws.close(1000, "cancelled");
}

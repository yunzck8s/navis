import type { CoworkEvent, PendingApproval } from "@navis/ipc-contract";

type Resolution = Pick<
  Extract<CoworkEvent, { type: "approval.resolved" }>,
  "sessionId" | "approvalId" | "invocationId" | "toolCallId"
>;

/** Model tool-call IDs can collide across siblings in a single session. */
export function findPendingApprovalForResolution<T extends PendingApproval>(
  pending: Iterable<T>,
  event: Resolution,
): T | undefined {
  let byInvocation: T | undefined;
  let byTool: T | undefined;
  let ambiguous = false;
  for (const card of pending) {
    if (event.sessionId && card.sessionId !== event.sessionId) continue;
    if (card.id === event.approvalId) return card;
    if (event.invocationId && card.invocationId === event.invocationId) {
      byInvocation = card;
    }
    if (event.sessionId && event.toolCallId && card.toolCallId === event.toolCallId) {
      if (byTool) ambiguous = true;
      byTool = card;
    }
  }
  if (event.invocationId) return byInvocation;
  // Only a unique legacy card without an invocation ID may use a weak match.
  return ambiguous || byTool?.invocationId ? undefined : byTool;
}

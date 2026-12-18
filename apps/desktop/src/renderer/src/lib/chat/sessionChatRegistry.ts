import { Chat } from "@ai-sdk/react";
import type {
  CoworkSession,
  PendingApproval,
  SessionTreeNode,
  SessionTreeSnapshot,
} from "@navis/ipc-contract";
import { ElectronIpcChatTransport } from "./electronIpcChatTransport";
import type { NavisMessageMetadata, NavisUIMessage } from "./navisUIMessage";
import { timelineToUIMessages } from "./timelineToUIMessages";

const chatInstances = new Map<string, Chat<NavisUIMessage>>();
const deniedToolCalls = new Map<string, Set<string>>();
const lastSyncedFingerprint = new Map<string, string>();
const liveStreamedChats = new Set<string>();
const pendingDispatches = new Map<string, () => void>();

// A Worker snapshot can arrive before the SDK has drained the previous stream.
// Keep only the latest offer and consume it once, after the SDK releases the turn.
export function scheduleQueueDispatch(sessionId: string, dispatch?: () => void): void {
  if (!dispatch) {
    pendingDispatches.delete(sessionId);
    return;
  }
  pendingDispatches.set(sessionId, dispatch);
  queueMicrotask(() => flushQueueDispatch(sessionId));
}

function flushQueueDispatch(sessionId: string): void {
  if (chatInstances.get(sessionId)?.status !== "ready") return;
  const dispatch = pendingDispatches.get(sessionId);
  pendingDispatches.delete(sessionId);
  dispatch?.();
}

export function getSessionChat(sessionId: string) {
  return chatInstances.get(sessionId);
}

export function markToolCallDenied(
  sessionId: string,
  toolCallId: string,
): void {
  if (!sessionId || !toolCallId) return;
  let set = deniedToolCalls.get(sessionId);
  if (!set) {
    set = new Set();
    deniedToolCalls.set(sessionId, set);
  }
  set.add(toolCallId);
}

export function isToolCallDenied(
  sessionId: string,
  toolCallId: string,
): boolean {
  return deniedToolCalls.get(sessionId)?.has(toolCallId) ?? false;
}

function timelineFingerprint(
  session: CoworkSession,
  pendingApprovals?: readonly PendingApproval[],
): string {
  const tail = session.timeline[session.timeline.length - 1];
  const pendingCount = (pendingApprovals ?? []).filter(
    (a) => a.sessionId === session.id,
  ).length;
  return `${session.timeline.length}:${tail?.id ?? ""}:${tail?.kind ?? ""}:${session.status}:${pendingCount}:${session.activeLeafId ?? ""}`;
}

/**
 * Returns or creates the singleton `Chat<NavisUIMessage>` instance for a session.
 * Living outside React component trees lets background streams continue seamlessly
 * when the user switches Cowork sessions or toggles to K8s/SSH workspaces.
 */
export function getOrCreateSessionChat(
  session: CoworkSession,
  pendingApprovals?: readonly PendingApproval[],
): Chat<NavisUIMessage> {
  let chat = chatInstances.get(session.id);
  const fp = timelineFingerprint(session, pendingApprovals);

  if (!chat) {
    const initialMessages = timelineToUIMessages(session, pendingApprovals);
    chat = new Chat<NavisUIMessage>({
      id: session.id,
      messages: initialMessages,
      transport: new ElectronIpcChatTransport(session.id),
      onFinish: () => {
        liveStreamedChats.add(session.id);
        lastSyncedFingerprint.set(session.id, fp);
        queueMicrotask(() => flushQueueDispatch(session.id));
      },
    });
    chatInstances.set(session.id, chat);
    lastSyncedFingerprint.set(session.id, fp);
  } else if (
    chat.status === "ready" &&
    !liveStreamedChats.has(session.id) &&
    lastSyncedFingerprint.get(session.id) !== fp
  ) {
    chat.messages = timelineToUIMessages(session, pendingApprovals);
    lastSyncedFingerprint.set(session.id, fp);
  }

  return chat;
}

export function forceSyncSessionChat(
  session: CoworkSession,
  pendingApprovals?: readonly PendingApproval[],
): void {
  const chat = chatInstances.get(session.id);
  if (!chat || chat.status !== "ready") return;
  liveStreamedChats.delete(session.id);
  const fp = timelineFingerprint(session, pendingApprovals);
  if (lastSyncedFingerprint.get(session.id) !== fp) {
    chat.messages = timelineToUIMessages(session, pendingApprovals);
    lastSyncedFingerprint.set(session.id, fp);
  }
}

export function disposeSessionChat(sessionId: string): void {
  pendingDispatches.delete(sessionId);
  const chat = chatInstances.get(sessionId);
  if (chat) {
    void chat.stop().catch(() => undefined);
    chatInstances.delete(sessionId);
  }
  lastSyncedFingerprint.delete(sessionId);
  liveStreamedChats.delete(sessionId);
  deniedToolCalls.delete(sessionId);
}

export function resetAllSessionChats(): void {
  pendingDispatches.clear();
  for (const chat of chatInstances.values()) {
    void chat.stop().catch(() => undefined);
  }
  chatInstances.clear();
  lastSyncedFingerprint.clear();
  liveStreamedChats.clear();
  deniedToolCalls.clear();
}

export interface TreeSiblingBranchInfo {
  node: SessionTreeNode;
  siblings: SessionTreeNode[];
  activeIndex: number;
  total: number;
  prevTargetId: string | null;
  nextTargetId: string | null;
}

/**
 * Resolves real Pi JSONL sibling branches for a given message/entry ID from a
 * `SessionTreeSnapshot` (persisted in `pi-session.jsonl`, replacing RAM-only branchStore).
 */
export function resolveTreeSiblingBranches(
  tree: SessionTreeSnapshot | undefined,
  entryId: string | undefined,
  role?: "user" | "assistant",
): TreeSiblingBranchInfo | null {
  if (!tree || tree.nodes.length === 0 || !entryId) return null;

  const byId = new Map(tree.nodes.map((n) => [n.id, n] as const));
  let target = byId.get(entryId);

  // Assistant UIMessage IDs may be prefixed with `asst-` or paired with a user node.
  if (!target && entryId.startsWith("asst-")) {
    target = byId.get(entryId.slice(5));
  }
  if (role === "assistant" && (!target || target.role === "user")) {
    const parentId = target?.id ?? entryId;
    const childAssistants = tree.nodes.filter(
      (n) => n.parentId === parentId && n.role === "assistant",
    );
    target =
      childAssistants.find((n) => n.isActiveBranch) ??
      childAssistants[childAssistants.length - 1];
  }
  if (!target) return null;

  const targetRole = role ?? target.role;
  const siblings = tree.nodes.filter(
    (n) =>
      n.parentId === target.parentId &&
      (!targetRole || !n.role || n.role === targetRole),
  );
  if (siblings.length <= 1) return null;

  const activeIdx = Math.max(
    0,
    siblings.findIndex((n) => n.id === target.id),
  );

  return {
    node: target,
    siblings,
    activeIndex: activeIdx,
    total: siblings.length,
    prevTargetId: activeIdx > 0 ? siblings[activeIdx - 1].id : null,
    nextTargetId:
      activeIdx < siblings.length - 1 ? siblings[activeIdx + 1].id : null,
  };
}

export function extractMessageText(message: NavisUIMessage): string {
  return message.parts
    .filter((p) => p.type === "text")
    .map((p) => p.text)
    .join("\n\n");
}

export function extractLastTurnUsage(messages: readonly NavisUIMessage[]): {
  metadata?: NavisMessageMetadata;
  totalSessionInput: number;
  totalSessionOutput: number;
  totalSessionCost: number;
} {
  let latestMeta: NavisMessageMetadata | undefined;
  let totalSessionInput = 0;
  let totalSessionOutput = 0;
  let totalSessionCost = 0;

  for (const m of messages) {
    if (m.role !== "assistant" || !m.metadata) continue;
    if (
      m.metadata.inputTokens !== undefined ||
      m.metadata.outputTokens !== undefined
    ) {
      latestMeta = m.metadata;
      totalSessionInput += m.metadata.inputTokens ?? 0;
      totalSessionOutput += m.metadata.outputTokens ?? 0;
      totalSessionCost += m.metadata.costUsd ?? 0;
    }
  }

  return {
    metadata: latestMeta,
    totalSessionInput,
    totalSessionOutput,
    totalSessionCost,
  };
}

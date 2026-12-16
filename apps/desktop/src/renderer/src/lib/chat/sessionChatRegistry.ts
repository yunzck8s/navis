import { Chat } from "@ai-sdk/react";
import type { CoworkSession, PendingApproval } from "@navis/ipc-contract";
import { ElectronIpcChatTransport } from "./electronIpcChatTransport";
import type { NavisMessageMetadata, NavisUIMessage } from "./navisUIMessage";
import { timelineToUIMessages } from "./timelineToUIMessages";

const chatInstances = new Map<string, Chat<NavisUIMessage>>();
export function getSessionChat(sessionId: string) {
  return chatInstances.get(sessionId);
}
const branchStore = new Map<string, Map<string, NavisUIMessage[]>>();
const activeBranchIdx = new Map<string, Map<string, number>>();
const deniedToolCalls = new Map<string, Set<string>>();
const branchListeners = new Set<() => void>();

export function markToolCallDenied(sessionId: string, toolCallId: string): void {
  if (!sessionId || !toolCallId) return;
  let set = deniedToolCalls.get(sessionId);
  if (!set) {
    set = new Set();
    deniedToolCalls.set(sessionId, set);
  }
  set.add(toolCallId);
}

export function isToolCallDenied(sessionId: string, toolCallId: string): boolean {
  return deniedToolCalls.get(sessionId)?.has(toolCallId) ?? false;
}

function notifyBranchChange(): void {
  for (const l of branchListeners) {
    l();
  }
}

export function subscribeBranchStore(listener: () => void): () => void {
  branchListeners.add(listener);
  return () => {
    branchListeners.delete(listener);
  };
}

function timelineFingerprint(
  session: CoworkSession,
  pendingApprovals?: readonly PendingApproval[],
): string {
  const tail = session.timeline[session.timeline.length - 1];
  const pendingCount = (pendingApprovals ?? []).filter(
    (a) => a.sessionId === session.id,
  ).length;
  return `${session.timeline.length}:${tail?.id ?? ""}:${tail?.kind ?? ""}:${session.status}:${pendingCount}`;
}

const lastSyncedFingerprint = new Map<string, string>();
const liveStreamedChats = new Set<string>();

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
  const chat = chatInstances.get(sessionId);
  if (chat) {
    void chat.stop().catch(() => undefined);
    chatInstances.delete(sessionId);
  }
  lastSyncedFingerprint.delete(sessionId);
  liveStreamedChats.delete(sessionId);
  branchStore.delete(sessionId);
  activeBranchIdx.delete(sessionId);
  deniedToolCalls.delete(sessionId);
}

export function resetAllSessionChats(): void {
  for (const chat of chatInstances.values()) {
    void chat.stop().catch(() => undefined);
  }
  chatInstances.clear();
  lastSyncedFingerprint.clear();
  liveStreamedChats.clear();
  branchStore.clear();
  activeBranchIdx.clear();
  deniedToolCalls.clear();
}

export function recordAssistantBranchBeforeRegenerate(
  sessionId: string,
  userMessageId: string,
  assistantMessage: NavisUIMessage,
): void {
  let sessionBranches = branchStore.get(sessionId);
  if (!sessionBranches) {
    sessionBranches = new Map();
    branchStore.set(sessionId, sessionBranches);
  }
  const existing = sessionBranches.get(userMessageId) ?? [];
  const cloned = structuredClone(assistantMessage);
  if (!existing.some((m) => m.id === cloned.id)) {
    sessionBranches.set(userMessageId, [...existing, cloned]);
  }
  let idxMap = activeBranchIdx.get(sessionId);
  if (!idxMap) {
    idxMap = new Map();
    activeBranchIdx.set(sessionId, idxMap);
  }
  // New regenerated response will become index = existing.length (latest)
  idxMap.set(userMessageId, existing.length + 1);
  notifyBranchChange();
}

export function getAssistantBranches(
  sessionId: string,
  userMessageId: string,
  liveAssistantMessage: NavisUIMessage,
): { branches: NavisUIMessage[]; activeIndex: number } {
  const stored = branchStore.get(sessionId)?.get(userMessageId) ?? [];
  if (stored.length === 0) {
    return { branches: [liveAssistantMessage], activeIndex: 0 };
  }
  const combined = stored.some((m) => m.id === liveAssistantMessage.id)
    ? stored
    : [...stored, liveAssistantMessage];
  const rawIdx =
    activeBranchIdx.get(sessionId)?.get(userMessageId) ?? combined.length - 1;
  const clamped = Math.max(0, Math.min(rawIdx, combined.length - 1));
  return { branches: combined, activeIndex: clamped };
}

export function setAssistantBranchIndex(
  sessionId: string,
  userMessageId: string,
  index: number,
): void {
  let idxMap = activeBranchIdx.get(sessionId);
  if (!idxMap) {
    idxMap = new Map();
    activeBranchIdx.set(sessionId, idxMap);
  }
  idxMap.set(userMessageId, index);
  notifyBranchChange();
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

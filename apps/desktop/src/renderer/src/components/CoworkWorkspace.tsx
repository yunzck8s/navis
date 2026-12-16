import { useChat } from "@ai-sdk/react";
import type { CoworkSession, TimelineEntry } from "@navis/ipc-contract";
import { Upload } from "lucide-react";
import {
  type DragEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useStickToBottomContext } from "use-stick-to-bottom";
import { coworkEventBus } from "../lib/chat/coworkEventBus";
import type { NavisUIMessage } from "../lib/chat/navisUIMessage";
import {
  extractLastTurnUsage,
  getOrCreateSessionChat,
  recordAssistantBranchBeforeRegenerate,
} from "../lib/chat/sessionChatRegistry";
import {
  timelineToUIMessages,
  uiMessageToTurnEntries,
} from "../lib/chat/timelineToUIMessages";
import {
  getConfiguredProfiles,
  getModelSpecForProfile,
  getTimeGreeting,
} from "../lib/modelConfig";
import { getNavisApi } from "../lib/navisClient";
import { useReducedMotion } from "../lib/useReducedMotion";
import { cn } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";
import { ApprovalCard, ElicitationCard } from "./ApprovalCard";
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from "./ai-elements/conversation";
import { ComposerCard, type QueuedDraftItem } from "./ComposerCard";
import { ChatEmptyStage } from "./chat/ChatEmptyStage";
import {
  AssistantMessageItem,
  partitionAssistantEntries,
  UserMessageItem,
} from "./chat/ChatMessageItem";
import { PendingTurnStatus } from "./TurnStatus";

function AutoScrollOnSendTrigger({
  triggerCount,
  enabled,
}: {
  triggerCount: number;
  enabled: boolean;
}) {
  const { scrollToBottom } = useStickToBottomContext();
  useEffect(() => {
    if (!enabled || triggerCount === 0) return;
    void scrollToBottom("smooth");
  }, [triggerCount, enabled, scrollToBottom]);
  return null;
}

function computeMessageWeight(msgs: readonly NavisUIMessage[]): number {
  let weight = msgs.length;
  for (const m of msgs) {
    weight += m.parts.length * 4;
    for (const p of m.parts) {
      if (p.type === "text" || p.type === "reasoning") {
        weight += p.text.length;
      }
    }
  }
  return weight;
}

function mergeArtifactPartsFromChat(
  timelineMsgs: NavisUIMessage[],
  chatMsgs: readonly NavisUIMessage[],
): NavisUIMessage[] {
  const lastChatAsst = [...chatMsgs]
    .reverse()
    .find((m) => m.role === "assistant");
  if (!lastChatAsst) return timelineMsgs;
  const artifactParts = lastChatAsst.parts.filter(
    (p) => p.type === "data-artifact",
  );
  if (artifactParts.length === 0) return timelineMsgs;

  let targetIdx = -1;
  for (let i = timelineMsgs.length - 1; i >= 0; i--) {
    if (timelineMsgs[i].role === "assistant") {
      targetIdx = i;
      break;
    }
  }
  if (targetIdx === -1) return timelineMsgs;

  const target = timelineMsgs[targetIdx];
  if (target.parts.some((p) => p.type === "data-artifact")) {
    return timelineMsgs;
  }
  const next = [...timelineMsgs];
  next[targetIdx] = {
    ...target,
    parts: [...target.parts, ...artifactParts],
  };
  return next;
}

const EMPTY_SESSION_PLACEHOLDER: CoworkSession = {
  id: "__navis-empty__",
  title: "新任务",
  createdAt: "1970-01-01T00:00:00.000Z",
  updatedAt: "1970-01-01T00:00:00.000Z",
  profileId: "",
  model: "",
  permissionMode: "ask",
  executionMode: "local",
  mountCount: 0,
  outputCount: 0,
  workspaceDir: "",
  status: "idle",
  mounts: [],
  uploads: [],
  outputs: [],
  timeline: [],
  pendingApprovals: 0,
};

export function CoworkWorkspace() {
  const activeSession = useAppStore((s) => s.activeSession);
  const pendingApprovals = useAppStore((s) => s.pendingApprovals);
  const pendingDialogs = useAppStore((s) => s.pendingDialogs);
  const profiles = useAppStore((s) => s.profiles);
  const thinkingEnabled = useAppStore((s) => s.thinkingEnabled);
  const thinkingEffort = useAppStore((s) => s.thinkingEffort);
  const displayName = useAppStore((s) => s.appSettings.displayName);
  const autoScrollOnSend = useAppStore((s) => s.appSettings.autoScrollOnSend);
  const reducedMotion = useReducedMotion();

  const prepareSessionForSend = useAppStore((s) => s.prepareSessionForSend);
  const interruptActiveSession = useAppStore((s) => s.interruptActiveSession);
  const uploadFiles = useAppStore((s) => s.uploadFiles);
  const removeUploadedFile = useAppStore((s) => s.removeUploadedFile);
  const uploadPastedFile = useAppStore((s) => s.uploadPastedFile);
  const steerMessage = useAppStore((s) => s.steerMessage);
  const decideApproval = useAppStore((s) => s.decideApproval);
  const answerDialog = useAppStore((s) => s.answerDialog);
  const openSettings = useAppStore((s) => s.openSettings);
  const openArtifactPreview = useAppStore((s) => s.openArtifactPreview);

  const sessionApprovals = useMemo(
    () =>
      pendingApprovals.filter(
        (a) => !activeSession || a.sessionId === activeSession.id,
      ),
    [activeSession, pendingApprovals],
  );
  const sessionDialogs = useMemo(
    () =>
      pendingDialogs.filter(
        (d) => !activeSession || d.sessionId === activeSession.id,
      ),
    [activeSession, pendingDialogs],
  );

  const effectiveSession = activeSession ?? EMPTY_SESSION_PLACEHOLDER;
  const chat = getOrCreateSessionChat(effectiveSession, sessionApprovals);

  const {
    messages: chatMessages,
    status: chatStatus,
    sendMessage: chatSendMessage,
    regenerate: chatRegenerate,
    stop: chatStop,
  } = useChat<NavisUIMessage>({ chat });

  const [draft, setDraft] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const [hoveredPrompt, setHoveredPrompt] = useState<string | null>(null);
  const [pendingAttachmentNames, setPendingAttachmentNames] = useState<string[]>(
    [],
  );
  const queuedBySession = useAppStore((s) => s.queuedBySession);
  const updateQueue = useAppStore((s) => s.updateQueue);
  const [steeringDraft, setSteeringDraft] = useState(false);
  const [sendScrollTick, setSendScrollTick] = useState(0);

  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const composerSlotRef = useRef<HTMLDivElement | null>(null);
  const prevTopRef = useRef<number | null>(null);
  const prevEmptyRef = useRef<boolean | null>(null);

  const greeting = useMemo(() => {
    const base = getTimeGreeting();
    const trimmed = displayName?.trim();
    return trimmed ? `${trimmed}，${base}` : base;
  }, [displayName]);

  const isWaitingDialog = activeSession?.status === "waiting_dialog";
  const isTurnActive =
    activeSession?.status === "running" ||
    activeSession?.status === "waiting_approval" ||
    isWaitingDialog ||
    (coworkEventBus.isSessionRunning(effectiveSession.id) &&
      (chatStatus === "submitted" || chatStatus === "streaming"));

  // Foreground session timeline updates atomically with every Zustand CoworkEvent;
  // when resuming a background stream whose chat messages lead session.timeline,
  // prefer the richer live chatMessages projection until persisted timeline catches up.
  const timelineMessages = useMemo(
    () =>
      activeSession
        ? timelineToUIMessages(activeSession, sessionApprovals)
        : [],
    [activeSession, sessionApprovals],
  );

  const messages = useMemo(() => {
    if (
      chatStatus !== "ready" &&
      computeMessageWeight(chatMessages) > computeMessageWeight(timelineMessages)
    ) {
      return chatMessages;
    }
    return mergeArtifactPartsFromChat(timelineMessages, chatMessages);
  }, [chatMessages, chatStatus, timelineMessages]);

  const showEmptyState = messages.length === 0;
  const hasBlockingPrompt =
    sessionApprovals.length > 0 || sessionDialogs.length > 0;

  const showPendingThinking = useMemo(() => {
    if (!isTurnActive || hasBlockingPrompt || messages.length === 0) {
      return false;
    }
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      if (msg.role === "user") {
        return true;
      }
      const entries = uiMessageToTurnEntries(
        msg,
        true,
        sessionApprovals.length > 0 ? sessionApprovals : undefined,
        effectiveSession.id,
      );
      const blocks = partitionAssistantEntries(entries, true);
      if (blocks.length === 0) {
        continue;
      }
      const lastBlock = blocks[blocks.length - 1];
      if (lastBlock.kind === "work_group") return false;
      if (
        lastBlock.kind === "assistant_text" &&
        (lastBlock.entry.streaming || lastBlock.pendingFold)
      ) {
        return false;
      }
      return true;
    }
    return false;
  }, [
    effectiveSession.id,
    hasBlockingPrompt,
    isTurnActive,
    messages,
    sessionApprovals,
  ]);

  const firstUserStartTs = useMemo(() => {
    const last = messages[messages.length - 1];
    if (last?.role === "user") return last.metadata?.timestamp;
    return undefined;
  }, [messages]);

  const pendingUploads = useMemo(() => {
    const uploads = activeSession?.uploads ?? [];
    if (pendingAttachmentNames.length === 0) return [];
    const allowed = new Set(pendingAttachmentNames);
    return uploads.filter((u) => allowed.has(u.name));
  }, [activeSession?.uploads, pendingAttachmentNames]);

  const configuredProfiles = useMemo(
    () => getConfiguredProfiles(profiles),
    [profiles],
  );
  const activeProfile = useMemo(() => {
    if (configuredProfiles.length === 0) return null;
    if (activeSession?.profileId) {
      const m = configuredProfiles.find(
        (p) => p.id === activeSession.profileId,
      );
      if (m) return m;
    }
    return configuredProfiles[0];
  }, [activeSession?.profileId, configuredProfiles]);
  const activeModelId = activeSession?.model || activeProfile?.model || "";

  const contextUsage = useMemo(() => {
    const { metadata } = extractLastTurnUsage(messages);
    const inTokens = metadata?.inputTokens ?? 0;
    const outTokens = metadata?.outputTokens ?? 0;
    const usedTokens = activeSession?.contextTokens ?? 0;
    const totalTokens = inTokens + outTokens;
    const maxTokens =
      metadata?.contextWindow ??
      (activeProfile
        ? getModelSpecForProfile(activeProfile, activeModelId).maxContextSize
        : undefined) ??
      128000;
    return {
      usedTokens,
      maxTokens,
      modelId: metadata?.model ?? activeModelId,
      usage:
        totalTokens > 0
          ? {
              inputTokens: inTokens,
              outputTokens: outTokens,
              totalTokens,
              inputTokenDetails: {
                noCacheTokens: undefined,
                cacheReadTokens: metadata?.cacheReadTokens,
                cacheWriteTokens: undefined,
              },
              outputTokenDetails: {
                textTokens: undefined,
                reasoningTokens: metadata?.reasoningTokens,
              },
            }
          : undefined,
    };
  }, [activeModelId, activeProfile, activeSession?.contextTokens, messages]);

  const sessionQueuedItems = activeSession
    ? (queuedBySession[activeSession.id] ?? [])
    : [];

  useEffect(() => {
    setPendingAttachmentNames([]);
  }, [activeSession?.id]);

  // Capture Composer Y position before React commits empty <-> active switch
  if (prevEmptyRef.current !== showEmptyState && composerSlotRef.current) {
    prevTopRef.current = composerSlotRef.current.getBoundingClientRect().top;
  }

  useLayoutEffect(() => {
    const prevEmpty = prevEmptyRef.current;
    prevEmptyRef.current = showEmptyState;
    const el = composerSlotRef.current;
    const prevTop = prevTopRef.current;
    prevTopRef.current = null;

    if (
      prevEmpty === null ||
      prevEmpty === showEmptyState ||
      !el ||
      prevTop === null ||
      reducedMotion ||
      typeof el.animate !== "function"
    ) {
      return;
    }
    const nextTop = el.getBoundingClientRect().top;
    const dy = prevTop - nextTop;
    if (Math.abs(dy) > 4) {
      el.animate(
        [{ transform: `translateY(${dy}px)` }, { transform: "translateY(0px)" }],
        {
          duration: 300,
          easing: "cubic-bezier(0.32, 0.72, 0, 1)",
        },
      );
    }
  }, [reducedMotion, showEmptyState]);

  const dispatchMessageWithText = useCallback(
    (rawText: string) => {
      const text = rawText.trim();
      if (!text) return;
      if (composerSlotRef.current) {
        prevTopRef.current = composerSlotRef.current.getBoundingClientRect().top;
      }
      setHoveredPrompt(null);

      const storeState = useAppStore.getState();
      const configured = getConfiguredProfiles(storeState.profiles);
      const curSession = storeState.activeSession;
      const profileValid =
        curSession && configured.some((p) => p.id === curSession.profileId);

      const attachments = pendingUploads.length > 0
        ? pendingUploads.map((u) => u.relativePath)
        : undefined;

      // Fast synchronous path when session & profile are already configured:
      // updates timeline synchronously and subscribes to CoworkEvents in the same tick.
      if (configured.length > 0 && curSession && profileValid) {
        const ts = new Date().toISOString();
        const userEntryId = `user-${crypto.randomUUID()}`;
        const optimisticEntry: TimelineEntry = {
          id: userEntryId,
          kind: "user",
          text,
          attachments,
          timestamp: ts,
        };
        const trimmedTitle = text.slice(0, 36);
        useAppStore.setState((s) => ({
          activeSession: s.activeSession
            ? {
                ...s.activeSession,
                title:
                  s.activeSession.timeline.length === 0 &&
                  (s.activeSession.title === "New Cowork Session" ||
                    s.activeSession.title === "新任务") &&
                  trimmedTitle
                    ? trimmedTitle
                    : s.activeSession.title,
                status: "running",
                timeline: [...s.activeSession.timeline, optimisticEntry],
              }
            : null,
        }));
        setDraft("");
        setPendingAttachmentNames([]);
        setSendScrollTick((n) => n + 1);
        void chatSendMessage(
          {
            id: userEntryId,
            role: "user",
            parts: [{ type: "text", text }],
            metadata: {
              timestamp: ts,
              timelineEntryId: userEntryId,
              ...(attachments?.length ? { attachments } : {}),
            },
          },
          {
            body: {
              attachments,
              thinkingEnabled: storeState.thinkingEnabled,
              thinkingEffort: storeState.thinkingEffort,
            },
          },
        );
        return;
      }

      void prepareSessionForSend(text, attachments).then((readySession) => {
        if (!readySession) return;
        setDraft("");
        setPendingAttachmentNames([]);
        setSendScrollTick((n) => n + 1);
        const readyChat = getOrCreateSessionChat(
          readySession,
          useAppStore.getState().pendingApprovals,
        );
        const latestState = useAppStore.getState();
        const lastTimelineUser = [...readySession.timeline]
          .reverse()
          .find((e) => e.kind === "user");
        const uid = lastTimelineUser?.id ?? `user-${crypto.randomUUID()}`;
        void readyChat.sendMessage(
          {
            id: uid,
            role: "user",
            parts: [{ type: "text", text }],
            metadata: {
              timestamp: new Date().toISOString(),
              timelineEntryId: uid,
              ...(attachments?.length ? { attachments } : {}),
            },
          },
          {
            body: {
              attachments,
              thinkingEnabled: latestState.thinkingEnabled,
              thinkingEffort: latestState.thinkingEffort,
            },
          },
        );
      });
    },
    [chatSendMessage, pendingUploads, prepareSessionForSend],
  );

  const handleSend = () => {
    if (!draft.trim() || isTurnActive || steeringDraft) return;
    dispatchMessageWithText(draft);
  };

  const handleStop = () => {
    void chatStop().catch(() => undefined);
    void interruptActiveSession();
  };

  const handleUploadFilesWithScoping = async (paths?: string[]) => {
    const beforeNames = new Set(
      (useAppStore.getState().activeSession?.uploads ?? []).map((u) => u.name),
    );
    await uploadFiles(paths);
    const afterUploads =
      useAppStore.getState().activeSession?.uploads ?? [];
    const added = afterUploads
      .filter((u) => !beforeNames.has(u.name))
      .map((u) => u.name);
    if (added.length > 0) {
      setPendingAttachmentNames((prev) =>
        Array.from(new Set([...prev, ...added])),
      );
    }
  };

  const handlePasteFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = async () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const base64 = result.includes(",") ? result.split(",")[1] : result;
      if (!base64) return;
      let sid = useAppStore.getState().activeSession?.id;
      if (!sid) {
        const created = await useAppStore.getState().createSession();
        sid = created?.id;
      }
      if (!sid) return;
      const uploaded = await uploadPastedFile(
        sid,
        file.name || `pasted-${Date.now()}.png`,
        file.type || "image/png",
        base64,
      );
      if (uploaded) {
        setPendingAttachmentNames((prev) =>
          Array.from(new Set([...prev, uploaded.name])),
        );
      }
    };
    reader.readAsDataURL(file);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragOver(false);
    const api = getNavisApi();
    const paths: string[] = [];
    for (const file of Array.from(e.dataTransfer.files)) {
      const viaPreload = api.window.getPathForFile?.(file);
      const fallbackPath = (file as File & { path?: string }).path;
      const resolved = viaPreload || fallbackPath;
      if (resolved) {
        paths.push(resolved);
      }
    }
    if (paths.length > 0) {
      void handleUploadFilesWithScoping(paths);
    }
  };

  const handleEnqueueDraft = () => {
    const text = draft.trim();
    if (!text || !activeSession || steeringDraft) return;
    const item: QueuedDraftItem = {
      id: "user-" + crypto.randomUUID(),
      text,
      attachments: pendingUploads.map((u) => u.relativePath),
      thinkingEnabled,
      thinkingEffort,
    };
    updateQueue(activeSession.id, (items) => [...items, item]);
    setDraft("");
    setPendingAttachmentNames([]);
  };

  const handleSteerDraft = async () => {
    const text = draft.trim();
    if (!text || !activeSession || steeringDraft) return;
    setSteeringDraft(true);
    try {
      const ok = await steerMessage(
        activeSession.id,
        text,
        pendingUploads.length > 0
          ? pendingUploads.map((u) => u.relativePath)
          : undefined,
        false,
      );
      if (ok && useAppStore.getState().activeSession?.id === activeSession.id) {
        setDraft((current) => current === draft ? "" : current);
        setPendingAttachmentNames((names) =>
          names.filter((name) => !pendingAttachmentNames.includes(name)),
        );
      }
    } finally {
      setSteeringDraft(false);
    }
  };

  const handleSteerQueued = async (id: string) => {
    if (!activeSession) return;
    const sid = activeSession.id;
    const item = useAppStore.getState().queuedBySession[sid]?.find((q) => q.id === id);
    if (!item || item.steering) return;
    const steering = steerMessage(sid, item.text, item.attachments, false);
    updateQueue(sid, (items) =>
      items.map((q) => q.id === id ? { ...q, steering } : q),
    );
    const ok = await steering;
    updateQueue(sid, (items) => ok
      ? items.filter((q) => q.id !== id)
      : items.map((q) => q.id === id ? item : q),
    );
  };

  const handleRemoveQueued = (id: string) => {
    if (!activeSession) return;
    updateQueue(activeSession.id, (items) => items.filter((q) => q.id !== id));
  };

  const restoreRejectedTurn = useCallback((reason: string) => {
    if (!activeSession) return;
    useAppStore.setState((s) =>
      s.activeSession?.id === activeSession.id
        ? { activeSession: { ...s.activeSession, timeline: activeSession.timeline, status: "error" } }
        : s,
    );
    useAppStore.getState().showToast(reason);
  }, [activeSession]);

  const handleRegenerate = useCallback(
    (pairedUserMessageId: string, assistantMessage: NavisUIMessage) => {
      if (!activeSession || isTurnActive) return;
      const targetIdx = activeSession.timeline.findIndex(
        (e) => e.kind === "user" && e.id === pairedUserMessageId,
      );
      if (targetIdx < 0) return;
      recordAssistantBranchBeforeRegenerate(
        activeSession.id,
        pairedUserMessageId,
        assistantMessage,
      );
      useAppStore.setState({
        activeSession: {
          ...activeSession,
          status: "running",
          timeline: activeSession.timeline.slice(0, targetIdx + 1),
        },
      });

      chat.messages = timelineMessages;
      void chatRegenerate({
        messageId: pairedUserMessageId,
        body: {
          timelineEntryId: pairedUserMessageId,
          onReplayRejected: restoreRejectedTurn,
          thinkingEnabled,
          thinkingEffort,
        },
      });
    },
    [
      activeSession,
      chat,
      chatRegenerate,
      isTurnActive,
      thinkingEffort,
      thinkingEnabled,
      timelineMessages,
      restoreRejectedTurn,
    ],
  );

  const handleEditAndResend = useCallback(
    (userMessage: NavisUIMessage, newText: string) => {
      const trimmed = newText.trim();
      if (!activeSession || isTurnActive || !trimmed) return;
      const targetEntryId = userMessage.metadata?.timelineEntryId ?? userMessage.id;
      if (!activeSession.timeline.some((e) => e.kind === "user" && e.id === targetEntryId)) return;

      useAppStore.setState((s) => {
        if (!s.activeSession || s.activeSession.id !== activeSession.id) {
          return s;
        }
        const curTimeline = s.activeSession.timeline;
        const idx = curTimeline.findIndex(
          (e) => e.kind === "user" && e.id === targetEntryId,
        );
        const nextTimeline =
          idx !== -1
            ? [
                ...curTimeline.slice(0, idx),
                { ...curTimeline[idx], text: trimmed } as TimelineEntry,
              ]
            : curTimeline;
        return {
          activeSession: {
            ...s.activeSession,
            status: "running",
            timeline: nextTimeline,
          },
        };
      });

      chat.messages = timelineMessages;
      const chatUserTarget = chat.messages.find((m) => m.id === userMessage.id);

      void chatSendMessage(
        {
          id: userMessage.id,
          role: "user",
          parts: [{ type: "text", text: trimmed }],
          ...(chatUserTarget ? { messageId: chatUserTarget.id } : {}),
          metadata: {
            ...userMessage.metadata,
            timelineEntryId: targetEntryId,
          },
        },
        {
          body: {
            editAndResend: true,
            onReplayRejected: restoreRejectedTurn,
            timelineEntryId: targetEntryId,
            thinkingEnabled,
            thinkingEffort,
          },
        },
      );
    },
    [
      activeSession,
      chat,
      chatSendMessage,
      isTurnActive,
      thinkingEffort,
      thinkingEnabled,
      timelineMessages,
      restoreRejectedTurn,
    ],
  );

  const persistentComposer = (
    <div
      ref={composerSlotRef}
      className={cn(
        "w-full",
        showEmptyState
          ? "max-w-[720px]"
          : "mx-auto max-w-[var(--navis-chat-max-w,760px)]",
      )}
    >
      <ComposerCard
        draft={draft}
        onDraftChange={setDraft}
        onSend={handleSend}
        dragOver={dragOver}
        centered={showEmptyState}
        placeholderOverride={draft ? undefined : hoveredPrompt ?? undefined}
        textareaRef={composerInputRef}
        isTurnActive={isTurnActive}
        onStop={handleStop}
        pendingUploads={pendingUploads}
        onUploadFiles={() => void handleUploadFilesWithScoping()}
        onPasteFile={handlePasteFile}
        onRemoveAttachment={async (filename) => {
          if (!activeSession?.id) return;
          const removed = await removeUploadedFile(activeSession.id, filename);
          if (!removed || useAppStore.getState().activeSession?.id !== activeSession.id) return;
          setPendingAttachmentNames((prev) =>
            prev.filter((n) => n !== filename),
          );
        }}
        contextUsage={contextUsage}
        queuedMessages={sessionQueuedItems}
        steeringDraft={steeringDraft}
        onEnqueueDraft={handleEnqueueDraft}
        onSteerDraft={() => void handleSteerDraft()}
        onSteerQueued={(id) => void handleSteerQueued(id)}
        onRemoveQueued={handleRemoveQueued}
      />
    </div>
  );

  return (
    <main
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      style={{ backgroundColor: "var(--bg-canvas)" }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setDragOver(false);
        }
      }}
      onDrop={handleDrop}
    >
      {showEmptyState ? (
        <ChatEmptyStage
          greeting={greeting}
          draft={draft}
          sessionApprovals={sessionApprovals}
          sessionDialogs={sessionDialogs}
          persistentComposer={persistentComposer}
          onDecideApproval={(id, decision, reason, updatedInput) =>
            void decideApproval(id, decision, reason, updatedInput)
          }
          onAnswerDialog={(id, answer) => void answerDialog(id, answer)}
          onHoverPromptChange={setHoveredPrompt}
          onSelectSuggestion={(prompt) => {
            setDraft(prompt);
            requestAnimationFrame(() => composerInputRef.current?.focus());
          }}
        />
      ) : (
        <>
          <Conversation
            data-testid="cowork-timeline"
            role="log"
            aria-live="polite"
            initial="instant"
            resize={autoScrollOnSend ? "smooth" : "instant"}
            className="navis-chat-log min-h-0 flex-1"
          >
            <AutoScrollOnSendTrigger
              triggerCount={sendScrollTick}
              enabled={autoScrollOnSend}
            />
            <ConversationContent className="mx-auto w-full max-w-[calc(var(--navis-chat-max-w,760px)+3rem)] gap-4 px-6 pt-3 pb-16">
              {messages.map((msg, idx) => {
                if (msg.role === "user") {
                  return (
                    <UserMessageItem
                      key={msg.id}
                      sessionId={effectiveSession.id}
                      uploads={activeSession?.uploads}
                      message={msg}
                      isTurnActive={isTurnActive}
                      onEditAndResend={handleEditAndResend}
                    />
                  );
                }
                const prevMsg = idx > 0 ? messages[idx - 1] : undefined;
                const pairedUserId =
                  prevMsg?.role === "user" ? prevMsg.id : undefined;
                return (
                  <AssistantMessageItem
                    key={msg.id}
                    sessionId={effectiveSession.id}
                    pairedUserMessageId={pairedUserId}
                    message={msg}
                    isTurnActive={isTurnActive}
                    isLastMessage={idx === messages.length - 1}
                    isWaitingDialog={isWaitingDialog}
                    sessionApprovals={sessionApprovals}
                    onRegenerate={handleRegenerate}
                    onOpenSettingsModels={() => openSettings("models")}
                    onOpenArtifact={(relPath) =>
                      void openArtifactPreview(relPath, false)
                    }
                  />
                );
              })}

              {showPendingThinking && (
                <PendingTurnStatus startedAt={firstUserStartTs} />
              )}
            </ConversationContent>

            <ConversationScrollButton
              data-testid="scroll-to-bottom-btn"
              className="navis-scroll-latest bottom-2 rounded-full border border-[var(--border-machined)] bg-[var(--bg-popover)] text-[var(--text-primary)] shadow-[var(--shadow-popover)] hover:bg-[var(--bg-hover)]"
            />
          </Conversation>

          <div className="navis-composer-mask shrink-0 px-6 pt-3 pb-5">
            <div className="mx-auto flex w-full max-w-[var(--navis-chat-max-w,760px)] flex-col gap-3">
              {sessionApprovals.length > 0 && (
                <div className="cds-approval-promote max-h-[42vh] space-y-2.5 overflow-y-auto">
                  {sessionApprovals.map((approval, idx) => (
                    <ApprovalCard
                      key={approval.id}
                      approval={approval}
                      isPrimary={idx === 0}
                      onDecide={(id, decision, reason, updatedInput) =>
                        void decideApproval(id, decision, reason, updatedInput)
                      }
                    />
                  ))}
                </div>
              )}

              {sessionDialogs.length > 0 && (
                <div className="cds-approval-promote max-h-[42vh] space-y-2.5 overflow-y-auto">
                  {sessionDialogs.map((dialog) => (
                    <ElicitationCard
                      key={dialog.id}
                      dialog={dialog}
                      onAnswer={(id, answer) => void answerDialog(id, answer)}
                    />
                  ))}
                </div>
              )}

              {persistentComposer}
            </div>
          </div>
        </>
      )}

      {dragOver && (
        <div
          className="cds-drop-ring-in pointer-events-none absolute inset-3 z-20 flex items-center justify-center rounded-[22px] border border-dashed"
          style={{
            borderColor: "var(--accent)",
            backgroundColor:
              "color-mix(in srgb, var(--accent) 8%, var(--bg-canvas) 88%)",
            boxShadow:
              "inset 0 0 0 1px var(--accent), inset 0 0 26px -2px color-mix(in srgb, var(--accent) 26%, transparent)",
          }}
        >
          <div className="cds-drop-icon-rise flex flex-col items-center gap-2">
            <div
              className="flex size-10 items-center justify-center rounded-xl text-white"
              style={{ backgroundColor: "var(--accent)" }}
            >
              <Upload className="size-4" />
            </div>
            <span
              className="rounded-xl px-4 py-1.5 text-[13px] font-medium"
              style={{
                backgroundColor: "var(--bg-elevated)",
                color: "var(--text-primary)",
                boxShadow: "var(--shadow-popover)",
              }}
            >
              松开即可上传文件到当前任务
            </span>
          </div>
        </div>
      )}
    </main>
  );
}

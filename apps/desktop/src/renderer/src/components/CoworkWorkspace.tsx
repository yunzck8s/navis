import { useChat } from "@ai-sdk/react";
import { InvestigationPanel } from "./InvestigationPanel";
import type {
  QueuedMessageItem,
  SessionTreeNode,
  TimelineEntry,
} from "@navis/ipc-contract";
import { GitFork, Upload } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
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
import { IMAGE_SIZE_ERROR, MAX_IMAGE_BYTES, imageMimeType } from "../../../shared/imageAttachments";
import { coworkEventBus } from "../lib/chat/coworkEventBus";
import type { NavisUIMessage } from "../lib/chat/navisUIMessage";
import {
  extractLastTurnUsage,
  getOrCreateSessionChat,
} from "../lib/chat/sessionChatRegistry";
import {
  timelineToUIMessages,
  uiMessageToTurnEntries,
} from "../lib/chat/timelineToUIMessages";
import { navisToast } from "../lib/feedback/toast";
import {
  getConfiguredProfiles,
  getModelSpecForProfile,
  resolveProfileModel,
  getTimeGreeting,
} from "../lib/modelConfig";
import { MOTION_SPRING, MOTION_TRANSITION } from "../lib/motion/presets";
import { getNavisApi } from "../lib/navisClient";
import { useReducedMotion } from "../lib/useReducedMotion";
import { cn } from "../lib/utils";
import { optimisticTurnState, useAppStore } from "../store/useAppStore";
import { ApprovalCard, ElicitationCard } from "./ApprovalCard";
import {
  Conversation,
  ConversationContent,
  JumpToLatestPill,
  ScrollHairlineShadow,
} from "./ai-elements/conversation";
import { ComposerCard } from "./ComposerCard";
import { ChatEmptyStage } from "./chat/ChatEmptyStage";
import {
  AssistantMessageItem,
  partitionAssistantEntries,
  type RegenerateOverrideOptions,
  UserMessageItem,
} from "./chat/ChatMessageItem";
import { SessionTreePopover } from "./SessionTreePopover";
import { MemorySessionDrawer } from "./memory/MemorySessionDrawer";
import { TaskActivity } from "./TaskActivity";
import { PendingTurnStatus } from "./TurnStatus";
import { NavisIcon } from "./ui/NavisIcon";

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

function detectDraggedPayloadKind(
  dataTransfer: DataTransfer | null,
): "media" | "files" {
  if (!dataTransfer) return "files";
  const items = Array.from(dataTransfer.items ?? []);
  if (
    items.some(
      (item) =>
        item.type.startsWith("image/") || item.type === "application/pdf",
    )
  ) {
    return "media";
  }
  return "files";
}

export function CoworkWorkspace({ visible = true }: { visible?: boolean }) {
  const activeSession = useAppStore((s) => s.activeSession);
  const draftSession = useAppStore((s) => s.draftSession);
  const pendingApprovals = useAppStore((s) => s.pendingApprovals);
  const submittingApprovalIds = useAppStore((s) => s.submittingApprovalIds);
  const pendingDialogs = useAppStore((s) => s.pendingDialogs);
  const profiles = useAppStore((s) => s.profiles);
  const thinkingEnabled = useAppStore((s) => s.thinkingEnabled);
  const thinkingEffort = useAppStore((s) => s.thinkingEffort);
  const displayName = useAppStore((s) => s.appSettings.displayName);
  const autoScrollOnSend = useAppStore((s) => s.appSettings.autoScrollOnSend);
  const queueBySession = useAppStore((s) => s.queueBySession);
  const sessionTreeBySession = useAppStore((s) => s.sessionTreeBySession);
  const forkOriginBySession = useAppStore((s) => s.forkOriginBySession);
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
  const updateFolderMountMode = useAppStore((s) => s.updateFolderMountMode);
  const enqueueFollowUp = useAppStore((s) => s.enqueueFollowUp);
  const reorderQueue = useAppStore((s) => s.reorderQueue);
  const updateQueued = useAppStore((s) => s.updateQueued);
  const promoteQueuedToSteer = useAppStore((s) => s.promoteQueuedToSteer);
  const resumeQueue = useAppStore((s) => s.resumeQueue);
  const removeQueued = useAppStore((s) => s.removeQueued);
  const refreshSessionTree = useAppStore((s) => s.refreshSessionTree);
  const navigateBranch = useAppStore((s) => s.navigateBranch);
  const forkSession = useAppStore((s) => s.forkSession);
  const compactSession = useAppStore((s) => s.compactSession);
  const selectSession = useAppStore((s) => s.selectSession);

  const sessionApprovals = useMemo(
    () =>
      pendingApprovals.filter(
        (a) => activeSession && a.sessionId === activeSession.id,
      ),
    [activeSession, pendingApprovals],
  );
  const sessionDialogs = useMemo(
    () =>
      pendingDialogs.filter(
        (d) => activeSession && d.sessionId === activeSession.id,
      ),
    [activeSession, pendingDialogs],
  );

  const effectiveSession = activeSession ?? draftSession;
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
  const [dragKind, setDragKind] = useState<"media" | "files">("files");
  const dragDepthRef = useRef(0);
  const prevVisibleRef = useRef(visible);
  const [pendingAttachmentNames, setPendingAttachmentNames] = useState<
    string[]
  >([]);
  const [steeringDraft, setSteeringDraft] = useState(false);
  const [sendScrollTick, setSendScrollTick] = useState(0);
  const [treeOpen, setTreeOpen] = useState(false);
  const [treeLoading, setTreeLoading] = useState(false);
  const [editingHistoryNode, setEditingHistoryNode] = useState<{
    id: string;
    preview?: string;
  } | null>(null);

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
  const sessionQueueState = activeSession
    ? queueBySession[activeSession.id]
    : undefined;
  const isTurnActive =
    sessionQueueState?.followUp[0]?.status === "starting" ||
    activeSession?.status === "running" ||
    activeSession?.status === "waiting_approval" ||
    isWaitingDialog ||
    (coworkEventBus.isSessionRunning(effectiveSession.id) &&
      (chatStatus === "submitted" || chatStatus === "streaming"));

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
    return timelineMessages;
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
    if (!activeSession) return draftSession.uploads;
    const uploads = activeSession.uploads;
    if (pendingAttachmentNames.length === 0) return [];
    const allowed = new Set(pendingAttachmentNames);
    return uploads.filter((u) => allowed.has(u.name));
  }, [activeSession, draftSession.uploads, pendingAttachmentNames]);

  const configuredProfiles = useMemo(
    () => getConfiguredProfiles(profiles),
    [profiles],
  );
  const activeProfile = useMemo(() => {
    if (configuredProfiles.length === 0) return null;
    if (effectiveSession.profileId) {
      const m = configuredProfiles.find(
        (p) => p.id === effectiveSession.profileId,
      );
      if (m) return m;
    }
    return configuredProfiles[0];
  }, [effectiveSession.profileId, configuredProfiles]);
  const activeModelId = activeProfile ? resolveProfileModel(activeProfile, effectiveSession.model) : "";
  const hasImages = pendingUploads.some((file) => imageMimeType(file.name));
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(0);

  function canSendDraft() {
    if (uploading || (!draft.trim() && !hasImages)) return false;
    if (hasImages && activeProfile) {
      const spec = activeProfile.modelSpecs?.find((s) => s.id === activeModelId);
      if (spec?.capabilities && !spec.capabilities.includes("vision")) {
        navisToast.error("当前模型不支持图片，请切换视觉模型，或在模型设置中确认视觉能力。");
        return false;
      }
    }
    return true;
  }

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

  const sessionTree = activeSession
    ? sessionTreeBySession[activeSession.id]
    : undefined;
  const forkOrigin = activeSession
    ? forkOriginBySession[activeSession.id]
    : undefined;

  useEffect(() => {
    setPendingAttachmentNames([]);
    setDraft("");
    setSteeringDraft(false);
    setEditingHistoryNode(null);
    setTreeOpen(false);
  }, [activeSession?.id, draftSession.key]);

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
          duration: 350,
          easing: "cubic-bezier(0.32, 0.72, 0, 1)",
        },
      );
    }
  }, [reducedMotion, showEmptyState]);

  const dispatchMessageWithText = useCallback(
    (rawText: string) => {
      const text = rawText.trim();
      if (composerSlotRef.current) {
        prevTopRef.current = composerSlotRef.current.getBoundingClientRect().top;
      }

      const storeState = useAppStore.getState();
      const configured = getConfiguredProfiles(storeState.profiles);
      const curSession = storeState.activeSession;
      const profileValid =
        curSession && configured.some((p) => p.id === curSession.profileId);

      const attachments =
        pendingUploads.length > 0
          ? pendingUploads.map((u) => u.relativePath)
          : undefined;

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
        useAppStore.setState((s) =>
          optimisticTurnState(curSession, optimisticEntry, s.sessions),
        );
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
          { ...readySession, timeline: readySession.timeline.slice(0, -1) },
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

  const restoreRejectedTurn = useCallback(
    (reason: string) => {
      if (!activeSession) return;
      const current = useAppStore.getState().activeSession;
      const last = current?.id === activeSession.id ? current.timeline.at(-1) : undefined;
      useAppStore.setState((s) =>
        s.activeSession?.id === activeSession.id
          ? {
              activeSession: {
                ...s.activeSession,
                timeline: activeSession.timeline,
                status: "error",
              },
            }
          : s,
      );
      // The gateway error event already provides a toast with a diagnostics action.
      if (last?.kind === "error" && last.code === "PROXY_LEASE_UNAVAILABLE" && last.message === reason) return;
      navisToast.error(reason, { id: `navis:replay:${activeSession.id}` });
    },
    [activeSession],
  );

  const handleEditAndResend = useCallback(
    (userMessage: NavisUIMessage, newText: string) => {
      const trimmed = newText.trim();
      if (!activeSession || isTurnActive || !trimmed) return;
      const targetEntryId =
        userMessage.metadata?.timelineEntryId ?? userMessage.id;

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
            ...chatUserTarget?.metadata,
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

  const handleSend = () => {
    if (isTurnActive || steeringDraft || !canSendDraft()) return;
    if (editingHistoryNode && activeSession) {
      if (!draft.trim()) return;
      const nodeId = editingHistoryNode.id;
      const syntheticUser: NavisUIMessage = {
        id: nodeId,
        role: "user",
        parts: [{ type: "text", text: draft.trim() }],
        metadata: {
          timelineEntryId: nodeId,
          ...(pendingUploads.length ? { attachments: pendingUploads.map((u) => u.relativePath) } : {}),
        },
      };
      setEditingHistoryNode(null);
      setDraft("");
      setPendingAttachmentNames([]);
      handleEditAndResend(syntheticUser, draft.trim());
      return;
    }
    dispatchMessageWithText(draft);
  };

  const handleStop = () => {
    void chatStop().catch(() => undefined);
    void interruptActiveSession();
  };

  const handleUploadFilesWithScoping = async (paths: string[]) => {
    const target = activeSession?.id;
    setUploading((count) => count + 1);
    const beforeNames = new Set(
      (useAppStore.getState().activeSession?.uploads ?? []).map((u) => u.name),
    );
    try {
      await uploadFiles(paths);
    } catch (error) {
      navisToast.error(error instanceof Error ? error.message : String(error));
      return;
    } finally {
      setUploading((count) => count - 1);
    }
    if (!target || useAppStore.getState().activeSession?.id !== target) return;
    const afterUploads = useAppStore.getState().activeSession?.uploads ?? [];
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
    const target = activeSession?.id ?? draftSession.key;
    const name = file.name.replace(/[<>:"/\\|?*]/g, "_").trim() ||
      (file.type === "image/png" ? "image.png" : "attachment");
    const imageType = imageMimeType(name);
    if (imageType && file.size > MAX_IMAGE_BYTES) {
      navisToast.error(IMAGE_SIZE_ERROR);
      return;
    }
    if (!imageType && file.type.startsWith("image/")) {
      navisToast.error("请选择 PNG、JPEG、WebP 或 GIF 图片");
      return;
    }
    const reader = new FileReader();
    setUploading((count) => count + 1);
    const done = () => setUploading((count) => count - 1);
    reader.onerror = () => {
      navisToast.error("无法读取附件");
      done();
    };
    reader.onload = async () => {
      try {
        const result = typeof reader.result === "string" ? reader.result : "";
        const base64 = result.split(",")[1];
        if (!base64) {
          navisToast.error("附件内容为空");
          return;
        }
        if (imageType && typeof createImageBitmap === "function") {
          try {
            const bitmap = await createImageBitmap(file);
            bitmap.close();
          } catch {
            navisToast.error("图片无法解码，请检查文件是否损坏");
            return;
          }
        }
        const now = useAppStore.getState();
        if ((now.activeSession?.id ?? now.draftSession.key) !== target) return;
        const uploaded = await uploadPastedFile(
          now.activeSession?.id ?? "",
          name,
          imageType || file.type,
          base64,
        );
        if (uploaded && useAppStore.getState().activeSession?.id === target) {
          setPendingAttachmentNames((prev) => Array.from(new Set([...prev, uploaded.name])));
        }
      } finally {
        done();
      }
    };
    reader.readAsDataURL(file);
  };

  useEffect(() => {
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = visible;
    if (!wasVisible && visible && sessionApprovals.length === 0) {
      queueMicrotask(() => {
        const el = composerInputRef.current;
        if (el && !el.closest("[inert]")) {
          el.focus();
        }
      });
    }
  }, [visible, sessionApprovals.length]);

  const attachFiles = (files: FileList) => {
    const api = getNavisApi();
    const paths: string[] = [];
    for (const file of Array.from(files)) {
      if (imageMimeType(file.name) || file.type.startsWith("image/")) {
        handlePasteFile(file);
        continue;
      }
      const resolved = api.window.getPathForFile?.(file) || (file as File & { path?: string }).path;
      if (resolved) paths.push(resolved);
    }
    if (paths.length) void handleUploadFilesWithScoping(paths);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragDepthRef.current = 0;
    setDragOver(false);
    attachFiles(e.dataTransfer.files);
  };

  const handleEnqueueDraft = async () => {
    if (!activeSession || steeringDraft || !canSendDraft()) return;
    const text = draft.trim() || "请分析所附图片。";
    setSteeringDraft(true);
    try {
      const accepted = await enqueueFollowUp(activeSession.id, {
        text,
        attachments: pendingUploads.map((u) => u.relativePath),
      });
      if (accepted && useAppStore.getState().activeSession?.id === activeSession.id) {
        setDraft((current) => (current === draft ? "" : current));
        setPendingAttachmentNames((names) =>
          names.filter((name) => !pendingAttachmentNames.includes(name)),
        );
      }
    } finally {
      setSteeringDraft(false);
    }
  };

  const handleSteerDraft = async () => {
    if (!activeSession || steeringDraft || !canSendDraft()) return;
    const text = draft.trim() || "请分析所附图片。";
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
      if (
        ok &&
        useAppStore.getState().activeSession?.id === activeSession.id
      ) {
        setDraft((current) => (current === draft ? "" : current));
        setPendingAttachmentNames((names) =>
          names.filter((name) => !pendingAttachmentNames.includes(name)),
        );
      }
    } finally {
      setSteeringDraft(false);
    }
  };

  const handlePromoteQueuedToSteer = (id: string) => {
    if (!activeSession) return;
    void promoteQueuedToSteer(activeSession.id, id);
  };

  const handleRemoveQueued = (id: string) => {
    if (!activeSession) return;
    void removeQueued(activeSession.id, id);
  };

  const handleReorderQueued = (next: QueuedMessageItem[]) => {
    if (!activeSession) return;
    void reorderQueue(
      activeSession.id,
      next.map((item) => item.id),
    );
  };

  const handleEditQueued = (id: string, nextText: string) => {
    if (!activeSession) return;
    void updateQueued(activeSession.id, id, nextText);
  };

  const handleResumeQueue = () => {
    if (!activeSession) return;
    void resumeQueue(activeSession.id);
  };

  const handleOpenTree = useCallback(() => {
    setTreeOpen(true);
    if (!activeSession) return;
    setTreeLoading(true);
    void refreshSessionTree(activeSession.id).finally(() =>
      setTreeLoading(false),
    );
  }, [activeSession, refreshSessionTree]);

  const handleNavigateBranch = useCallback(
    (targetEntryId: string) => {
      if (!activeSession || isTurnActive) return;
      setTreeOpen(false);
      void navigateBranch(activeSession.id, targetEntryId);
    },
    [activeSession, isTurnActive, navigateBranch],
  );

  const handleForkFromNode = useCallback(
    (fromEntryId: string) => {
      if (!activeSession || isTurnActive) return;
      setTreeOpen(false);
      void forkSession(activeSession.id, fromEntryId);
    },
    [activeSession, forkSession, isTurnActive],
  );

  const handleForkCurrentLeaf = useCallback(() => {
    if (!activeSession || isTurnActive) return;
    const leafId =
      activeSession.activeLeafId ??
      sessionTree?.activeLeafId ??
      activeSession.timeline[activeSession.timeline.length - 1]?.id;
    if (!leafId) return;
    void forkSession(activeSession.id, leafId);
  }, [activeSession, forkSession, isTurnActive, sessionTree?.activeLeafId]);

  const handleEditFromTree = useCallback((node: SessionTreeNode) => {
    // R10: Editing from tree strictly prefills Composer without mutating activeLeafId!
    setTreeOpen(false);
    setEditingHistoryNode({ id: node.id, preview: node.preview });
    setDraft(node.preview ?? "");
    requestAnimationFrame(() => composerInputRef.current?.focus());
  }, []);

  const handleRegenerate = useCallback(
    (
      pairedUserMessageId: string,
      _assistantMessage: NavisUIMessage,
      override?: RegenerateOverrideOptions,
    ) => {
      if (!activeSession || isTurnActive) return;
      const targetIdx = activeSession.timeline.findIndex(
        (e) => e.kind === "user" && e.id === pairedUserMessageId,
      );
      if (targetIdx < 0) return;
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
          thinkingEffort: override?.effort ?? thinkingEffort,
          ...(override?.profileId ? { profileId: override.profileId } : {}),
          ...(override?.model ? { model: override.model } : {}),
          ...(override?.effort ? { effort: override.effort } : {}),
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

  const handleCompactAndRetry = useCallback(() => {
    if (!activeSession || isTurnActive) return;
    void compactSession(activeSession.id);
  }, [activeSession, compactSession, isTurnActive]);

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
      {activeSession && !activeSession.readOnlySession && (
        <InvestigationPanel key={activeSession.id} session={activeSession}
          onClaim={(text) => setDraft((value) => [value, text].filter(Boolean).join("\n\n"))} />
      )}
      <TaskActivity />
      <ComposerCard
        draft={draft}
        onDraftChange={setDraft}
        onSend={handleSend}
        dragOver={dragOver}
        centered={showEmptyState}
        textareaRef={composerInputRef}
        isTurnActive={isTurnActive}
        onStop={handleStop}
        pendingUploads={pendingUploads}
        onUploadFiles={() => fileInput.current?.click()}
        onPasteFile={handlePasteFile}
        onRemoveAttachment={async (filename) => {
          if (!activeSession) {
            await removeUploadedFile("", filename);
            return;
          }
          const removed = await removeUploadedFile(activeSession.id, filename);
          if (
            !removed ||
            useAppStore.getState().activeSession?.id !== activeSession.id
          )
            return;
          setPendingAttachmentNames((prev) =>
            prev.filter((n) => n !== filename),
          );
        }}
        contextUsage={contextUsage}
        queueState={sessionQueueState}
        steeringDraft={steeringDraft || uploading > 0}
        onEnqueueDraft={handleEnqueueDraft}
        onSteerDraft={() => void handleSteerDraft()}
        onPromoteQueuedToSteer={handlePromoteQueuedToSteer}
        onRemoveQueued={handleRemoveQueued}
        onReorderQueued={handleReorderQueued}
        onEditQueued={handleEditQueued}
        onResumeQueue={handleResumeQueue}
        onOpenTree={handleOpenTree}
        onForkSession={handleForkCurrentLeaf}
        onCompact={(focus) => void compactSession(activeSession?.id, focus)}
        editingHistoryNode={editingHistoryNode}
        onCancelEditingHistory={() => {
          setEditingHistoryNode(null);
          setDraft("");
        }}
      />
    </div>
  );

  return (
    <main
      data-density="editorial"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
      style={{ backgroundColor: "var(--bg-canvas)" }}
      onDragEnter={(e) => {
        e.preventDefault();
        dragDepthRef.current += 1;
        setDragKind(detectDraggedPayloadKind(e.dataTransfer));
        setDragOver(true);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (
          dragDepthRef.current === 0 ||
          !e.currentTarget.contains(e.relatedTarget as Node | null)
        ) {
          dragDepthRef.current = 0;
          setDragOver(false);
        }
      }}
      onDrop={handleDrop}
    >
      <input
        hidden
        multiple
        type="file"
        ref={fileInput}
        onChange={(event) => {
          if (event.target.files) attachFiles(event.target.files);
          event.target.value = "";
        }}
      />
      {forkOrigin && (
        <div
          data-testid="fork-origin-banner"
          className="flex items-center justify-center border-b px-4 py-1 text-[11.5px]"
          style={{
            borderColor: "var(--border-hairline)",
            backgroundColor: "var(--bg-elevated)",
            color: "var(--ink-secondary, var(--text-secondary))",
          }}
        >
          <button
            type="button"
            onClick={() => void selectSession(forkOrigin.sourceSessionId)}
            className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11.5px]"
            style={{ color: "var(--accent)" }}
          >
            <GitFork className="size-3" />
            <span>分叉自：{forkOrigin.sourceTitle}</span>
          </button>
        </div>
      )}

      {showEmptyState ? (
        <ChatEmptyStage
          greeting={greeting}
          draft={draft}
          sessionApprovals={sessionApprovals}
          sessionDialogs={sessionDialogs}
          persistentComposer={persistentComposer}
          onDecideApproval={(id, decision, reasonOrOptions, updatedInput) =>
            void decideApproval(id, decision, reasonOrOptions, updatedInput)
          }
          onAnswerDialog={(id, answer) => void answerDialog(id, answer)}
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
            resize="instant"
            className="navis-chat-log min-h-0 flex-1"
          >
            <ScrollHairlineShadow />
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
                      sessionTree={sessionTree}
                      onEditAndResend={handleEditAndResend}
                      onNavigateBranch={handleNavigateBranch}
                      onForkFromNode={handleForkFromNode}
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
                    sessionTree={sessionTree}
                    profiles={profiles}
                    onRegenerate={handleRegenerate}
                    onNavigateBranch={handleNavigateBranch}
                    onForkFromNode={handleForkFromNode}
                    onOpenTree={handleOpenTree}
                    onCompactAndRetry={handleCompactAndRetry}
                    onOpenSettingsModels={() => openSettings("models")}
                    onOpenSettingsDeveloper={() => openSettings("developer")}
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

            <JumpToLatestPill isTurnActive={isTurnActive} />
          </Conversation>

          <div className="navis-composer-mask shrink-0 px-6 pt-3 pb-5">
            <div className="mx-auto flex w-full max-w-[var(--navis-chat-max-w,760px)] flex-col gap-3">
              {sessionApprovals.length > 0 && (
                <div className="cds-approval-promote max-h-[42vh] space-y-2.5 overflow-y-auto">
                  {sessionApprovals.map((approval) => (
                    <ApprovalCard
                      key={approval.id}
                      approval={approval}
                      submitting={Boolean(submittingApprovalIds[approval.id])}
                      onDowngradeRwd={
                        approval.mountId
                          ? (mountId) =>
                              void updateFolderMountMode(
                                mountId ?? approval.mountId!,
                                "rw",
                              )
                          : undefined
                      }
                      onDecide={(id, decision, reasonOrOptions, updatedInput) =>
                        void decideApproval(
                          id,
                          decision,
                          reasonOrOptions,
                          updatedInput,
                        )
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

      <SessionTreePopover
        open={treeOpen}
        tree={sessionTree}
        loading={treeLoading}
        onClose={() => setTreeOpen(false)}
        onNavigateBranch={handleNavigateBranch}
        onEditNode={handleEditFromTree}
        onForkNode={handleForkFromNode}
        onRefresh={() => {
          if (!activeSession) return;
          setTreeLoading(true);
          void refreshSessionTree(activeSession.id).finally(() =>
            setTreeLoading(false),
          );
        }}
      />

      <AnimatePresence>
        {dragOver && (
          <motion.div
            key="cowork-drop-overlay"
            data-testid="cowork-drop-overlay"
            initial={{ opacity: 0, scale: 1.01 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{
              opacity: 0,
              scale: 0.99,
              transition: MOTION_TRANSITION.exitPopover,
            }}
            transition={MOTION_SPRING.popover}
            className="pointer-events-none absolute inset-3 z-20 flex items-center justify-center rounded-[22px] border border-dashed"
            style={{
              borderColor: "var(--accent)",
              backgroundColor:
                "color-mix(in srgb, var(--accent) 8%, var(--bg-canvas) 88%)",
              boxShadow:
                "inset 0 0 0 1px var(--accent), inset 0 0 26px -2px color-mix(in srgb, var(--accent) 26%, transparent)",
            }}
          >
            <motion.div
              initial={{ opacity: 0, y: 12, scale: 0.92 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={MOTION_SPRING.tactile}
              className="flex flex-col items-center gap-2"
            >
              <div
                className="flex size-10 items-center justify-center rounded-xl"
                style={{
                  backgroundColor: "var(--accent-solid, var(--accent))",
                  color: "var(--ink-on-accent, #ffffff)",
                }}
              >
                <NavisIcon icon={Upload} scale="lg" />
              </div>
              <span
                className="rounded-xl px-4 py-1.5 text-[13px] font-medium"
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  color: "var(--ink-primary, var(--text-primary))",
                  boxShadow: "var(--shadow-md)",
                }}
              >
                {dragKind === "media"
                  ? "松开即可附加图片 / PDF 到当前对话"
                  : "松开即可上传文件到当前任务"}
              </span>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
      <MemorySessionDrawer />
    </main>
  );
}

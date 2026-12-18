import { randomUUID } from "node:crypto";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ImageContent } from "@earendil-works/pi-ai";
import type {
  AgentSession,
  SessionEntry,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import {
  createAttemptCancellationGuard,
  installStreamCancellationGuard,
  type AttemptCancellationGuard,
} from "./attemptCancellationGuard.js";
import { appendTimelineAnchor } from "./piSessionPersistence.js";
import type {
  PiTurnDoneEvent,
  PiWorkerEvent,
  QueuedMessageItem,
  QueueUpdatedEvent,
} from "./types.js";

export interface StartingAttemptState {
  turnId: string;
  itemId: string;
  preStartLeafId: string | null;
  preStartEntryIds: ReadonlySet<string>;
  observedUserMessages: Set<AgentMessage>;
  observedAbortedAssistantMessages: Set<AgentMessage>;
  leakedUserEntryId: string | null;
  lastAssistantMessage: AssistantMessage | undefined;
  lastAutoRetryError: string | undefined;
  lastCompactionError: string | undefined;
  agentSettled: boolean;
  agentSettledAborted: boolean;
  guard: AttemptCancellationGuard;
  cancelled: boolean;
  started: boolean;
  lateStartAborted: boolean;
  handled: boolean;
  settled: boolean;
}

export interface QueueCoordinatorConfig {
  sessionId: string;
  session: Pick<
    AgentSession,
    | "prompt"
    | "abort"
    | "waitForIdle"
    | "refreshContext"
    | "steer"
    | "subscribe"
    | "agent"
    | "modelRuntime"
  >;
  sessionManager: Pick<
    SessionManager,
    | "getLeafId"
    | "getEntry"
    | "getEntries"
    | "getBranch"
    | "branch"
    | "resetLeaf"
    | "appendCustomEntry"
    | "appendCustomMessageEntry"
    | "appendSessionInfo"
  >;
  emitEvent: (ev: PiWorkerEvent) => void;
  resolveQueuedAttachments?: (
    attachments?: string[],
  ) => Promise<{ note: string; images?: ImageContent[] }>;
  onBeginTurn?: (turnId: string) => void;
  onInitialStopAbort?: () => void;
  onLateStartAbort?: () => void;
}

export interface DispatchNextQueuedResult {
  ok: boolean;
  reason?: string;
}

export interface ReorderQueueResult {
  ok: boolean;
  errorCode?: "LOCKED_STARTING_ITEM" | "INVALID_ORDER";
  items: QueuedMessageItem[];
}

export interface PromoteToSteerResult {
  ok: boolean;
  errorCode?: "NO_ACTIVE_TURN" | "ITEM_NOT_FOUND" | "ITEM_LOCKED" | "STEER_FAILED";
}

/**
 * Identifies the exact entry IDs owned by THIS cancelled attempt without ever
 * matching by raw prompt text (immune to Pi image resize coordinate notes,
 * image omission notices, or input transforms).
 */
function collectAttemptOwnedLeakedEntryIds(
  branch: readonly SessionEntry[],
  attempt: StartingAttemptState,
): { leakedUserEntryId: string | null; leakedEntryIds: Set<string> } {
  const leakedEntryIds = new Set<string>();
  let leakedUserEntryId: string | null = attempt.leakedUserEntryId;

  // Pass 1: Match by exact AgentMessage identity observed on this attempt's `message_end`.
  for (const entry of branch) {
    if (attempt.preStartEntryIds.has(entry.id) || entry.type !== "message") {
      continue;
    }
    if (
      entry.message.role === "user" &&
      attempt.observedUserMessages.has(entry.message)
    ) {
      if (leakedUserEntryId === null) {
        leakedUserEntryId = entry.id;
      }
      leakedEntryIds.add(entry.id);
    } else if (
      entry.message.role === "assistant" &&
      entry.message.stopReason === "aborted" &&
      attempt.observedAbortedAssistantMessages.has(entry.message)
    ) {
      leakedEntryIds.add(entry.id);
    }
  }

  // Pass 2 (fallback if sessionManager cloned messages or a minimal session skipped `subscribe`):
  // Because only one attempt is active at a time, the first newly-appended user message entry
  // after `preStartEntryIds` (and any subsequent aborted assistant message entry) belongs to this attempt.
  if (leakedUserEntryId === null) {
    for (const entry of branch) {
      if (attempt.preStartEntryIds.has(entry.id) || entry.type !== "message") {
        continue;
      }
      if (entry.message.role === "user") {
        leakedUserEntryId = entry.id;
        leakedEntryIds.add(entry.id);
        break;
      }
    }
  }

  if (leakedUserEntryId !== null) {
    const userIdx = branch.findIndex((entry) => entry.id === leakedUserEntryId);
    if (userIdx >= 0) {
      for (const entry of branch.slice(userIdx + 1)) {
        if (attempt.preStartEntryIds.has(entry.id) || entry.type !== "message") {
          continue;
        }
        if (
          entry.message.role === "assistant" &&
          entry.message.stopReason === "aborted"
        ) {
          leakedEntryIds.add(entry.id);
        }
      }
    }
  }

  return { leakedUserEntryId, leakedEntryIds };
}

/**
 * R11 + Round 5 Scoped Rollback Follow-Up / Steering Queue Coordinator.
 *
 * Key invariants:
 * - Single queue authority (never double-enqueues into Pi's internal `session.followUp()`).
 * - Holds head in `status: "starting"` until non-cancelled `preflightResult("started")`.
 * - Suppresses leaked session events while a cancelled pre-start attempt unwinds.
 * - **Round 5 Scoped Rollback**: Tracks the cancelled attempt's specific leaked user entry
 *   and its direct parent, rewinding ONLY the leaked attempt entries and preserving any
 *   concurrent legitimate `custom` / `custom_message` entries written during auth wait
 *   (whether landed BEFORE or AFTER the leaked user entry)!
 * - Emits `unwinding` & `canResume` on `queue.updated`, and ALWAYS re-broadcasts
 *   `queue.updated({ unwinding: false, canResume: true })` in `finally`.
 * - Locks `status === "starting"` items in `reorderQueue` (`LOCKED_STARTING_ITEM`).
 * - Cleanly settles `preflightResult("handled")` and no-start returns.
 */
export class NavisQueueCoordinator {
  private readonly cfg: QueueCoordinatorConfig;
  private steering: QueuedMessageItem[] = [];
  private followUp: QueuedMessageItem[] = [];
  private paused = false;
  private isTurnActive = false;
  private activeTurnId: string | null = null;
  private activeStartingAttempt: StartingAttemptState | null = null;
  private readonly dispatchedTurnIds = new Set<string>();
  private readonly cancelledTurnIds = new Set<string>();
  private readonly emittedTurnDoneIds = new Set<string>();
  private treeWriteChain: Promise<void> = Promise.resolve();
  private initialAbortCount = 0;
  private lateStartAbortCount = 0;

  constructor(cfg: QueueCoordinatorConfig) {
    this.cfg = cfg;
  }

  getSnapshot(): Omit<QueueUpdatedEvent, "type" | "sessionId" | "timestamp"> {
    const unwinding = Boolean(
      this.activeStartingAttempt && !this.activeStartingAttempt.settled,
    );
    return {
      steering: this.steering.map((i) => ({ ...i })),
      followUp: this.followUp.map((i) => ({ ...i })),
      paused: this.paused,
      unwinding,
      canResume: !unwinding,
      readyForDispatch:
        !this.isTurnActive && !this.paused && !unwinding &&
        this.followUp[0]?.status === "queued",
    };
  }

  getAbortCounters(): { initialAbortCalls: number; lateAbortCalls: number } {
    return {
      initialAbortCalls: this.initialAbortCount,
      lateAbortCalls: this.lateStartAbortCount,
    };
  }

  isPaused(): boolean {
    return this.paused;
  }

  setTurnActive(active: boolean, turnId?: string): void {
    this.isTurnActive = active;
    if (active && this.followUp.length === 0) this.paused = false;
    if (turnId !== undefined) {
      this.activeTurnId = active ? turnId : null;
    }
    if (!active && this.followUp.length > 0) this.emitQueueUpdated();
  }

  hasActiveAttempt(): boolean {
    return this.activeStartingAttempt !== null;
  }

  getAttemptGuard(): AttemptCancellationGuard | undefined {
    return this.activeStartingAttempt?.guard;
  }

  onTurnSettled(status: PiTurnDoneEvent["status"]): void {
    if (status !== "completed" && this.followUp.length > 0) this.paused = true;
  }

  /** R11: Event bridge checks this to isolate/suppress leaked events from cancelled attempts. */
  shouldSuppressSessionEvent(): boolean {
    return Boolean(
      this.activeStartingAttempt &&
        this.activeStartingAttempt.cancelled &&
        !this.activeStartingAttempt.started,
    );
  }

  /** Serializes concurrent session tree writes (`custom` / `custom_message`) with rollback. */
  enqueueTreeWrite<T>(fn: () => T | Promise<T>): Promise<T> {
    const run = this.treeWriteChain.then(fn, fn);
    this.treeWriteChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private emitQueueUpdated(): void {
    const snap = this.getSnapshot();
    this.cfg.emitEvent({
      type: "queue.updated",
      sessionId: this.cfg.sessionId,
      timestamp: new Date().toISOString(),
      ...snap,
    });
  }

  private emitTurnDoneOnce(
    turnId: string,
    opts: { status: "completed" | "failed" | "cancelled"; error?: string },
  ): void {
    if (this.emittedTurnDoneIds.has(turnId)) return;
    this.emittedTurnDoneIds.add(turnId);
    const ev: PiTurnDoneEvent = {
      type: "turn.done",
      sessionId: this.cfg.sessionId,
      timestamp: new Date().toISOString(),
      turnId,
      status: opts.status,
      ...(opts.error ? { error: opts.error, isError: true } : {}),
    };
    this.cfg.emitEvent(ev);
  }

  enqueueFollowUp(item: {
    id?: string;
    text: string;
    attachments?: string[];
  }): QueuedMessageItem {
    const entry: QueuedMessageItem = {
      id: item.id ?? `q-${randomUUID().slice(0, 8)}`,
      text: item.text,
      ...(item.attachments ? { attachments: [...item.attachments] } : {}),
      createdAt: new Date().toISOString(),
      status: "queued",
    };
    this.followUp.push(entry);
    this.emitQueueUpdated();
    return { ...entry };
  }

  resumeQueue(): { ok: boolean; errorCode?: "PREVIOUS_ATTEMPT_UNWINDING" } {
    if (this.activeStartingAttempt && !this.activeStartingAttempt.settled) {
      return { ok: false, errorCode: "PREVIOUS_ATTEMPT_UNWINDING" };
    }
    this.paused = false;
    this.emitQueueUpdated();
    return { ok: true };
  }

  updateQueued(
    id: string,
    text: string,
    attachments?: string[],
  ): { ok: boolean; errorCode?: "ITEM_NOT_FOUND" | "ITEM_LOCKED" } {
    const target = this.followUp.find((item) => item.id === id);
    if (!target) return { ok: false, errorCode: "ITEM_NOT_FOUND" };
    if (target.status !== "queued") {
      return { ok: false, errorCode: "ITEM_LOCKED" };
    }
    target.text = text;
    if (attachments !== undefined) target.attachments = [...attachments];
    this.emitQueueUpdated();
    return { ok: true };
  }

  removeQueued(
    id: string,
  ): { ok: boolean; errorCode?: "ITEM_NOT_FOUND" | "ITEM_LOCKED" } {
    const idx = this.followUp.findIndex((item) => item.id === id);
    if (idx < 0) return { ok: false, errorCode: "ITEM_NOT_FOUND" };
    if (this.followUp[idx]!.status !== "queued") {
      return { ok: false, errorCode: "ITEM_LOCKED" };
    }
    this.followUp.splice(idx, 1);
    if (this.followUp.length === 0) {
      this.paused = false;
    }
    this.emitQueueUpdated();
    return { ok: true };
  }

  clearQueue(): void {
    this.followUp = this.followUp.filter((i) => i.status === "starting");
    if (this.followUp.length === 0) {
      this.paused = false;
    }
    this.emitQueueUpdated();
  }

  /**
   * R11: Locks every `status === "starting"` item in its exact index position,
   * rejecting moves like `["B", "A", "C"]` when `A` is `"starting"` (`LOCKED_STARTING_ITEM`),
   * while preserving `paused` state unchanged!
   */
  reorderQueue(orderedIds: string[]): ReorderQueueResult {
    const current = this.followUp;
    if (!Array.isArray(orderedIds) || orderedIds.length !== current.length) {
      return {
        ok: false,
        errorCode: "INVALID_ORDER",
        items: current.map((i) => ({ ...i })),
      };
    }
    const byId = new Map(current.map((item) => [item.id, item]));
    if (
      new Set(orderedIds).size !== current.length ||
      orderedIds.some((id) => !byId.has(id))
    ) {
      return {
        ok: false,
        errorCode: "INVALID_ORDER",
        items: current.map((i) => ({ ...i })),
      };
    }
    for (let i = 0; i < current.length; i++) {
      if (current[i]!.status === "starting" && orderedIds[i] !== current[i]!.id) {
        return {
          ok: false,
          errorCode: "LOCKED_STARTING_ITEM",
          items: current.map((item) => ({ ...item })),
        };
      }
    }
    this.followUp = orderedIds.map((id) => byId.get(id)!);
    this.emitQueueUpdated();
    return { ok: true, items: this.followUp.map((i) => ({ ...i })) };
  }

  async promoteQueuedToSteer(id: string): Promise<PromoteToSteerResult> {
    if (!this.isTurnActive) {
      return { ok: false, errorCode: "NO_ACTIVE_TURN" };
    }
    const idx = this.followUp.findIndex((i) => i.id === id);
    if (idx < 0) return { ok: false, errorCode: "ITEM_NOT_FOUND" };
    const item = this.followUp[idx]!;
    if (item.status !== "queued") {
      return { ok: false, errorCode: "ITEM_LOCKED" };
    }
    // Keep the item locked in its queue position until Pi accepts the steer.
    const turnId = this.activeTurnId;
    item.status = "starting";
    try {
      const files = await this.cfg.resolveQueuedAttachments?.(item.attachments);
      if (!this.isTurnActive || this.activeTurnId !== turnId) {
        item.status = "queued";
        this.emitQueueUpdated();
        return { ok: false, errorCode: "NO_ACTIVE_TURN" };
      }
      await this.cfg.session.steer(item.text + (files?.note ?? ""), files?.images);
    } catch {
      item.status = "queued";
      this.emitQueueUpdated();
      return { ok: false, errorCode: "STEER_FAILED" };
    }
    this.followUp = this.followUp.filter((entry) => entry !== item);
    const steeringItem: QueuedMessageItem = {
      ...item,
      status: "steering",
      steering: true,
    };
    this.steering.push(steeringItem);
    this.emitQueueUpdated();
    return { ok: true };
  }

  private commitStartedHead(item: QueuedMessageItem, turnId: string): void {
    const idx = this.followUp.findIndex((i) => i.id === item.id);
    if (idx >= 0) {
      this.followUp.splice(idx, 1);
      this.cfg.emitEvent({
        type: "queue.started",
        sessionId: this.cfg.sessionId,
        timestamp: new Date().toISOString(),
        turnId,
        entryId: item.id,
        text: item.text,
        attachments: item.attachments,
      });
    }
  }

  /**
   * Round 5 Scoped Rollback:
   * Rolls back ONLY the leaked entries appended by this cancelled attempt (e.g. Pi's
   * `agent-session.js:831-843` user entry and any aborted empty assistant entry),
   * preserving EVERY concurrent legitimate `custom` / `custom_message` entry written
   * during auth wait (whether BEFORE or AFTER the leaked user entry)!
   */
  private async rollbackLeakedPreStartEntry(
    attempt: StartingAttemptState,
  ): Promise<void> {
    await this.cfg.session.waitForIdle().catch(() => undefined);

    await this.enqueueTreeWrite(() => {
      const branch = this.cfg.sessionManager.getBranch();
      const { leakedUserEntryId, leakedEntryIds } =
        collectAttemptOwnedLeakedEntryIds(branch, attempt);
      attempt.leakedUserEntryId = leakedUserEntryId;

      const firstLeakIdx = branch.findIndex((entry) =>
        leakedEntryIds.has(entry.id),
      );
      if (firstLeakIdx < 0) {
        return;
      }

      const firstLeaked = branch[firstLeakIdx]!;
      const directParentId = firstLeaked.parentId;

      // Preserve any legitimate entries that landed AFTER the leaked entry on the same branch.
      const postLeakLegitimate = branch
        .slice(firstLeakIdx + 1)
        .filter((entry) => !leakedEntryIds.has(entry.id));

      // Rewind to the exact direct parent of the leaked entry (preserving anything before it, e.g. `custom1`!).
      if (directParentId === null) {
        this.cfg.sessionManager.resetLeaf();
      } else {
        this.cfg.sessionManager.branch(directParentId);
      }

      // Replay any legitimate non-leaked entries that happened to land after the leaked user entry.
      for (const preserved of postLeakLegitimate) {
        if (preserved.type === "custom") {
          this.cfg.sessionManager.appendCustomEntry(
            preserved.customType,
            preserved.data,
          );
        } else if (preserved.type === "custom_message") {
          this.cfg.sessionManager.appendCustomMessageEntry(
            preserved.customType,
            preserved.content,
            preserved.display,
            preserved.details,
          );
        } else if (
          preserved.type === "session_info" &&
          preserved.name !== undefined
        ) {
          this.cfg.sessionManager.appendSessionInfo(preserved.name);
        }
      }

      this.cfg.session.refreshContext();
      this.cfg.emitEvent({
        type: "session.tree.updated",
        sessionId: this.cfg.sessionId,
        timestamp: new Date().toISOString(),
        activeLeafId: this.cfg.sessionManager.getLeafId(),
      });
    });
  }

  async dispatchNextQueued(
    req: { expectedItemId: string; turnId: string },
    onAccepted?: () => void,
  ): Promise<DispatchNextQueuedResult> {
    if (this.dispatchedTurnIds.has(req.turnId)) {
      return { ok: false, reason: "DUPLICATE_HANDSHAKE" };
    }
    if (this.activeStartingAttempt && !this.activeStartingAttempt.settled) {
      return { ok: false, reason: "PREVIOUS_ATTEMPT_UNWINDING" };
    }
    if (this.isTurnActive || this.paused) {
      return {
        ok: false,
        reason: this.paused ? "QUEUE_PAUSED" : "TURN_ALREADY_ACTIVE",
      };
    }
    const head = this.followUp[0];
    if (!head || head.id !== req.expectedItemId || head.status !== "queued") {
      return { ok: false, reason: "QUEUE_HEAD_MISMATCH" };
    }

    const preStartLeafId = this.cfg.sessionManager.getLeafId();
    const preStartEntryIds = new Set(
      this.cfg.sessionManager.getEntries().map((e) => e.id),
    );
    const guard = createAttemptCancellationGuard({
      isExternallyCancelled: () => this.cancelledTurnIds.has(req.turnId),
    });

    const attempt: StartingAttemptState = {
      turnId: req.turnId,
      itemId: head.id,
      preStartLeafId,
      preStartEntryIds,
      observedUserMessages: new Set(),
      observedAbortedAssistantMessages: new Set(),
      leakedUserEntryId: null,
      lastAssistantMessage: undefined,
      lastAutoRetryError: undefined,
      lastCompactionError: undefined,
      agentSettled: false,
      agentSettledAborted: false,
      guard,
      cancelled: false,
      started: false,
      lateStartAborted: false,
      handled: false,
      settled: false,
    };

    this.dispatchedTurnIds.add(req.turnId);
    head.status = "starting";
    this.activeTurnId = req.turnId;
    this.activeStartingAttempt = attempt;
    this.cfg.onBeginTurn?.(req.turnId);
    this.emitQueueUpdated();

    const isAttemptCancelled = () =>
      attempt.cancelled ||
      guard.isCancelled() ||
      this.cancelledTurnIds.has(req.turnId);

    const revertStartingHeadToPaused = () => {
      const curHead = this.followUp.find((i) => i.id === head.id);
      if (curHead && curHead.status === "starting") {
        curHead.status = "queued";
      }
      this.paused = true;
      this.emitQueueUpdated();
    };

    const installedStreamGuard = installStreamCancellationGuard(
      this.cfg.session,
      guard,
    );

    const unsubscribeAttemptEvents = this.cfg.session.subscribe((ev) => {
      if (ev.type === "message_end") {
        if (ev.message.role === "user") {
          attempt.observedUserMessages.add(ev.message);
        } else if (ev.message.role === "assistant") {
          attempt.lastAssistantMessage = ev.message;
          if (ev.message.stopReason === "aborted") {
            attempt.observedAbortedAssistantMessages.add(ev.message);
          }
        }
      } else if (ev.type === "auto_retry_start") {
        attempt.lastAutoRetryError = ev.errorMessage;
      } else if (ev.type === "auto_retry_end") {
        if (ev.success) {
          attempt.lastAutoRetryError = undefined;
        } else if (ev.finalError) {
          attempt.lastAutoRetryError = ev.finalError;
        }
      } else if (ev.type === "compaction_end") {
        if (ev.willRetry) {
          attempt.lastCompactionError = undefined;
        } else if (ev.errorMessage) {
          attempt.lastCompactionError = ev.errorMessage;
        }
      } else if (ev.type === "agent_settled") {
        attempt.agentSettled = true;
        attempt.agentSettledAborted = ev.aborted;
      }
    });

    try {
      // Acknowledge admission before I/O. Completion is reported via turn.done.
      onAccepted?.();
      const files = await this.cfg.resolveQueuedAttachments?.(head.attachments);
      if (isAttemptCancelled()) {
        attempt.cancelled = true;
        guard.cancel("Cancelled before prompt");
        revertStartingHeadToPaused();
        this.emitTurnDoneOnce(req.turnId, { status: "cancelled" });
        return { ok: false, reason: "cancelled" };
      }

      await this.cfg.session.prompt(head.text + (files?.note ?? ""), {
        images: files?.images,
        expandPromptTemplates: false,
        preflightResult: (res) => {
          if (res === "started") {
            if (isAttemptCancelled() || this.activeStartingAttempt !== attempt) {
              attempt.cancelled = true;
              attempt.lateStartAborted = true;
              this.lateStartAbortCount += 1;
              this.cfg.onLateStartAbort?.();
              guard.handleLateStart(this.cfg.session);
              return;
            }
            attempt.started = true;
            this.isTurnActive = true;
            this.commitStartedHead(head, req.turnId);
            this.emitQueueUpdated();
          } else if (res === "handled") {
            attempt.handled = true;
            if (!isAttemptCancelled()) {
              this.commitStartedHead(head, req.turnId);
              this.emitQueueUpdated();
            }
          }
        },
      });

      if (attempt.started) {
        appendTimelineAnchor(this.cfg.sessionManager, head.id, preStartEntryIds);
      }
      if (isAttemptCancelled()) {
        if (!attempt.started) {
          await this.rollbackLeakedPreStartEntry(attempt);
          revertStartingHeadToPaused();
        }
        this.emitTurnDoneOnce(req.turnId, { status: "cancelled" });
        return { ok: false, reason: "cancelled" };
      }

      if (attempt.handled) {
        this.emitTurnDoneOnce(req.turnId, { status: "completed" });
        return { ok: true, reason: "handled" };
      }

      if (!attempt.started) {
        await this.rollbackLeakedPreStartEntry(attempt);
        revertStartingHeadToPaused();
        this.emitTurnDoneOnce(req.turnId, {
          status: "failed",
          error: "Prompt returned without starting a run",
        });
        return { ok: false, reason: "NO_START_SETTLED" };
      }

      // R11 P1 #4: Pi can resolve `prompt()` normally even when the settled final
      // assistant message ended with `stopReason === "error"` (e.g. non-retryable 400
      // or exhausted retries) or `"aborted"`. Inspect settled outcome before completing.
      const finalAssistant = attempt.lastAssistantMessage;
      if (
        attempt.agentSettledAborted ||
        finalAssistant?.stopReason === "aborted"
      ) {
        this.paused = true;
        this.emitQueueUpdated();
        this.emitTurnDoneOnce(req.turnId, { status: "cancelled" });
        return { ok: false, reason: "cancelled" };
      }

      if (finalAssistant?.stopReason === "error") {
        const errorMessage =
          finalAssistant.errorMessage?.trim() ||
          attempt.lastAutoRetryError?.trim() ||
          attempt.lastCompactionError?.trim() ||
          "Model request failed (stopReason=error)";
        this.paused = true;
        this.emitQueueUpdated();
        this.emitTurnDoneOnce(req.turnId, {
          status: "failed",
          error: errorMessage,
        });
        return { ok: false, reason: "POST_START_ERROR" };
      }

      this.emitTurnDoneOnce(req.turnId, { status: "completed" });
      return { ok: true };
    } catch (err) {
      const cancelled = isAttemptCancelled();
      if (!attempt.started) {
        await this.rollbackLeakedPreStartEntry(attempt);
        revertStartingHeadToPaused();
        const status = cancelled ? "cancelled" : "failed";
        this.emitTurnDoneOnce(req.turnId, {
          status,
          ...(cancelled
            ? {}
            : { error: err instanceof Error ? err.message : String(err) }),
        });
        return { ok: false, reason: status };
      }
      this.paused = true;
      this.emitQueueUpdated();
      this.emitTurnDoneOnce(req.turnId, {
        status: cancelled ? "cancelled" : "failed",
        ...(cancelled
          ? {}
          : { error: err instanceof Error ? err.message : String(err) }),
      });
      return { ok: false, reason: cancelled ? "cancelled" : "POST_START_ERROR" };
    } finally {
      unsubscribeAttemptEvents();
      installedStreamGuard.restore();
      guard.dispose();
      attempt.settled = true;
      if (this.activeStartingAttempt === attempt) {
        this.activeStartingAttempt = null;
      }
      if (this.activeTurnId === req.turnId) {
        this.isTurnActive = false;
      }
      // R11: Always re-broadcast queue.updated with `{ unwinding: false, canResume: true }` on settle!
      this.emitQueueUpdated();
    }
  }

  async abortTurn(): Promise<void> {
    const attempt = this.activeStartingAttempt;
    if (attempt && !attempt.settled) {
      attempt.cancelled = true;
      this.cancelledTurnIds.add(attempt.turnId);
      attempt.guard.cancel("Turn aborted by user");
      if (!attempt.started) {
        const curHead = this.followUp.find((i) => i.id === attempt.itemId);
        if (curHead && curHead.status === "starting") {
          curHead.status = "queued";
        }
        this.paused = true;
        this.emitQueueUpdated();
        this.emitTurnDoneOnce(attempt.turnId, { status: "cancelled" });
      } else {
        this.paused = true;
        this.emitQueueUpdated();
      }
      this.initialAbortCount += 1;
      this.cfg.onInitialStopAbort?.();
      await this.cfg.session.abort().catch(() => undefined);
      return;
    }

    if (this.isTurnActive) {
      this.paused = true;
      this.emitQueueUpdated();
      this.initialAbortCount += 1;
      this.cfg.onInitialStopAbort?.();
      await this.cfg.session.abort().catch(() => undefined);
    }
  }
}

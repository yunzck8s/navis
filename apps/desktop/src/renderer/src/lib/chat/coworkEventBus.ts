import type { CoworkEvent } from "@navis/ipc-contract";

type EventListener = (event: CoworkEvent) => void;

interface PendingDeltaBatch {
  textDelta?: { sessionId: string; timestamp: string; delta: string };
  thinkingDelta?: { sessionId: string; timestamp: string; delta: string };
  rafHandle: number | ReturnType<typeof setTimeout> | null;
  usingRaf: boolean;
}

/**
 * Coalesces high-frequency `text.delta` and `thinking.delta` events per animation
 * frame (~16ms) per session while flushing immediately before any non-delta event
 * (`tool.call`, `approval.requested`, `turn.done`, `error`, etc.) so strict stream
 * ordering invariants are preserved with zero per-token React/IPC thrash.
 */
class CoworkEventBus {
  private readonly sessionListeners = new Map<string, Set<EventListener>>();
  private readonly globalListeners = new Set<EventListener>();
  private readonly pendingDeltas = new Map<string, PendingDeltaBatch>();
  private readonly runningSessions = new Set<string>();
  private batchingEnabled =
    typeof process === "undefined" || !process.env?.VITEST;

  setBatchingEnabled(enabled: boolean): void {
    this.batchingEnabled = enabled;
  }

  subscribeSession(sessionId: string, listener: EventListener): () => void {
    let set = this.sessionListeners.get(sessionId);
    if (!set) {
      set = new Set();
      this.sessionListeners.set(sessionId, set);
    }
    set.add(listener);
    return () => {
      const current = this.sessionListeners.get(sessionId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.sessionListeners.delete(sessionId);
      }
    };
  }

  subscribeGlobal(listener: EventListener): () => void {
    this.globalListeners.add(listener);
    return () => {
      this.globalListeners.delete(listener);
    };
  }

  isSessionRunning(sessionId: string): boolean {
    return this.runningSessions.has(sessionId);
  }

  markSessionRunning(sessionId: string, running: boolean): void {
    if (running) {
      this.runningSessions.add(sessionId);
    } else {
      this.runningSessions.delete(sessionId);
    }
  }

  private emitImmediate(event: CoworkEvent): void {
    for (const listener of this.globalListeners) {
      listener(event);
    }
    const listeners = this.sessionListeners.get(event.sessionId);
    if (listeners) {
      for (const listener of listeners) {
        listener(event);
      }
    }
  }

  flushSession(sessionId: string): void {
    const batch = this.pendingDeltas.get(sessionId);
    if (!batch) return;
    this.pendingDeltas.delete(sessionId);

    if (batch.rafHandle !== null) {
      if (batch.usingRaf && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(batch.rafHandle as number);
      } else {
        clearTimeout(batch.rafHandle as ReturnType<typeof setTimeout>);
      }
    }

    if (batch.thinkingDelta) {
      this.emitImmediate({
        type: "thinking.delta",
        sessionId: batch.thinkingDelta.sessionId,
        timestamp: batch.thinkingDelta.timestamp,
        delta: batch.thinkingDelta.delta,
      });
    }
    if (batch.textDelta) {
      this.emitImmediate({
        type: "text.delta",
        sessionId: batch.textDelta.sessionId,
        timestamp: batch.textDelta.timestamp,
        delta: batch.textDelta.delta,
      });
    }
  }

  private scheduleFlush(sessionId: string, batch: PendingDeltaBatch): void {
    if (batch.rafHandle !== null) return;
    if (typeof requestAnimationFrame === "function") {
      batch.usingRaf = true;
      batch.rafHandle = requestAnimationFrame(() => {
        batch.rafHandle = null;
        this.flushSession(sessionId);
      });
    } else {
      batch.usingRaf = false;
      batch.rafHandle = setTimeout(() => {
        batch.rafHandle = null;
        this.flushSession(sessionId);
      }, 16);
    }
  }

  publish(event: CoworkEvent): void {
    const sid = event.sessionId;
    if (event.type === "session.init") {
      this.runningSessions.add(sid);
    } else if (event.type === "turn.done") {
      this.runningSessions.delete(sid);
    }

    if (this.batchingEnabled && event.type === "text.delta") {
      this.runningSessions.add(sid);
      const batch = this.pendingDeltas.get(sid) ?? {
        rafHandle: null,
        usingRaf: false,
      };
      if (batch.thinkingDelta) {
        // Flush pending thinking before switching to text delta
        this.flushSession(sid);
      }
      const nextBatch = this.pendingDeltas.get(sid) ?? {
        rafHandle: null,
        usingRaf: false,
      };
      nextBatch.textDelta = nextBatch.textDelta
        ? {
            sessionId: sid,
            timestamp: event.timestamp,
            delta: nextBatch.textDelta.delta + event.delta,
          }
        : {
            sessionId: sid,
            timestamp: event.timestamp,
            delta: event.delta,
          };
      this.pendingDeltas.set(sid, nextBatch);
      this.scheduleFlush(sid, nextBatch);
      return;
    }

    if (this.batchingEnabled && event.type === "thinking.delta") {
      this.runningSessions.add(sid);
      const batch = this.pendingDeltas.get(sid) ?? {
        rafHandle: null,
        usingRaf: false,
      };
      if (batch.textDelta) {
        // Flush pending text before switching to thinking delta
        this.flushSession(sid);
      }
      const nextBatch = this.pendingDeltas.get(sid) ?? {
        rafHandle: null,
        usingRaf: false,
      };
      nextBatch.thinkingDelta = nextBatch.thinkingDelta
        ? {
            sessionId: sid,
            timestamp: event.timestamp,
            delta: nextBatch.thinkingDelta.delta + event.delta,
          }
        : {
            sessionId: sid,
            timestamp: event.timestamp,
            delta: event.delta,
          };
      this.pendingDeltas.set(sid, nextBatch);
      this.scheduleFlush(sid, nextBatch);
      return;
    }

    // Any non-delta event flushes buffered text/thinking first to guarantee strict order
    this.flushSession(sid);
    this.emitImmediate(event);
  }
}

export const coworkEventBus = new CoworkEventBus();

import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Context,
  type Model,
  type ModelsApiStreamOptions,
  type ModelsSimpleStreamOptions,
  type SimpleStreamOptions,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import type {
  AgentSession,
  InlineExtension,
  ModelRuntime,
} from "@earendil-works/pi-coding-agent";

const NON_COPYABLE_FN_KEYS = new Set<string | symbol>([
  "length",
  "name",
  "arguments",
  "caller",
  "prototype",
]);

function copyFunctionMetadata<T extends object>(source: object, target: T): T {
  for (const key of Reflect.ownKeys(source)) {
    if (NON_COPYABLE_FN_KEYS.has(key)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (!descriptor) continue;
    try {
      Object.defineProperty(target, key, descriptor);
    } catch {
      // Skip non-configurable descriptors that cannot be redefined on the target function.
    }
  }
  return target;
}

/**
 * Builds an immediately terminated `AssistantMessageEventStream` conforming to
 * Pi's `StreamFn` non-throwing contract (`pi-agent-core/dist/types.d.ts:11-17`),
 * ensuring a cancelled attempt NEVER enters the wrapped underlying stream function.
 */
export function createAbortedAssistantStream(
  model: Model<Api>,
  reason = "Attempt cancelled before model stream request (R23)",
): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  const abortedMessage: AssistantMessage = {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
      },
    },
    stopReason: "aborted",
    errorMessage: reason,
    timestamp: Date.now(),
  };
  stream.push({
    type: "error",
    reason: "aborted",
    error: abortedMessage,
  });
  stream.end(abortedMessage);
  return stream;
}

/**
 * R11 + R23 shared per-attempt cancellation guard across main sessions and subagents.
 *
 * Guards all 3 gates:
 * 1. Late `preflightResult("started")` -> non-throwing `session.abort()`
 * 2. Model stream request entry -> returns aborted `AssistantMessageEventStream`
 *    WITHOUT invoking the underlying `ModelRuntime.streamSimple` / `agent.streamFunction`
 *    (guaranteeing `underlyingStreamCalls === 0`!)
 * 3. Tool execution entry (`tool_call` hook) -> blocks immediately (`0` tool executions)
 *
 * Honors Pi 1.10.0 real runtime semantics:
 * - Instance property is `agent.streamFunction` (not `streamFn`).
 * - `sdk.js:289-290` registers the default `agent.streamFunction` in a module-private
 *   `WeakMap` (`markRuntimeStreamFunction`) so compaction/summarization auth skips
 *   redundant credential pre-resolution. Wrapping `session.modelRuntime.streamSimple`
 *   preserves that WeakMap identity verbatim, while wrapping `session.agent.streamFunction`
 *   preserves all own string and symbol metadata properties.
 * - `before_agent_start` fires BEFORE `preflightResult("started")` and Pi catches/records
 *   extension exceptions, so cancellation NEVER relies on throwing inside an extension hook.
 */
export interface AttemptCancellationGuard {
  readonly signal: AbortSignal;
  isCancelled(): boolean;
  cancel(reason?: string): void;
  getCancelReason(): string | undefined;
  /** Gate 1: non-throwing late `preflightResult("started")` handler. */
  handleLateStart(session: Pick<AgentSession, "abort">): boolean;
  /** Gate 2: wraps a Pi `StreamFn` preserving own/symbol metadata and never invoking base when cancelled. */
  wrapStreamFunction(baseStreamFn: StreamFn): StreamFn;
  /** Gate 3: tool execution entry check. */
  checkToolEntry(toolName: string): { block: true; reason: string } | undefined;
  /** Detaches any parent `AbortSignal` listener registered by this guard (idempotent). */
  dispose(): void;
}

export interface CreateAttemptCancellationGuardOptions {
  parentSignal?: AbortSignal;
  isExternallyCancelled?: () => boolean;
  /** Optional hook fired once when `parentSignal` is already aborted or aborts. */
  onParentAbort?: () => void;
}

export function createAttemptCancellationGuard(
  opts?: CreateAttemptCancellationGuardOptions,
): AttemptCancellationGuard {
  const controller = new AbortController();
  let cancelReason: string | undefined;
  let disposed = false;
  let parentAbortListener: (() => void) | undefined;

  const detachParentListener = (): void => {
    if (parentAbortListener && opts?.parentSignal) {
      opts.parentSignal.removeEventListener("abort", parentAbortListener);
      parentAbortListener = undefined;
    }
  };

  const isCancelled = (): boolean =>
    Boolean(
      controller.signal.aborted ||
        opts?.parentSignal?.aborted ||
        opts?.isExternallyCancelled?.(),
    );

  const cancel = (reason = "Attempt cancelled"): void => {
    if (!cancelReason) {
      cancelReason = reason;
    }
    detachParentListener();
    if (!controller.signal.aborted) {
      controller.abort(new DOMException(reason, "AbortError"));
    }
  };

  if (opts?.parentSignal) {
    if (opts.parentSignal.aborted) {
      cancel("Parent signal already aborted");
      opts.onParentAbort?.();
    } else {
      parentAbortListener = () => {
        parentAbortListener = undefined;
        cancel("Parent signal aborted");
        opts.onParentAbort?.();
      };
      opts.parentSignal.addEventListener("abort", parentAbortListener, {
        once: true,
      });
    }
  }

  return {
    signal: controller.signal,
    isCancelled,
    cancel,
    getCancelReason: () => cancelReason,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      detachParentListener();
    },
    handleLateStart(session: Pick<AgentSession, "abort">): boolean {
      if (!isCancelled()) return false;
      cancel("Late start aborted");
      // Pi `agent-session.js:1548` invokes `onStarted` before its try/finally — NEVER throw here!
      void session.abort().catch(() => undefined);
      return true;
    },
    wrapStreamFunction(baseStreamFn: StreamFn): StreamFn {
      const guarded: StreamFn = (
        model: Model<Api>,
        context: TranscriptContext,
        streamOpts?: SimpleStreamOptions,
      ): AssistantMessageEventStream | Promise<AssistantMessageEventStream> => {
        if (isCancelled() || streamOpts?.signal?.aborted) {
          return createAbortedAssistantStream(
            model,
            cancelReason ?? "Attempt cancelled before model stream request (R23)",
          );
        }
        const combinedSignal = streamOpts?.signal
          ? AbortSignal.any([streamOpts.signal, controller.signal])
          : controller.signal;
        if (combinedSignal.aborted) {
          return createAbortedAssistantStream(
            model,
            cancelReason ?? "Attempt cancelled before model stream request (R23)",
          );
        }
        return baseStreamFn(model, context, {
          ...(streamOpts ?? {}),
          signal: combinedSignal,
        });
      };
      return copyFunctionMetadata(baseStreamFn, guarded);
    },
    checkToolEntry(toolName: string) {
      if (!isCancelled()) return undefined;
      return {
        block: true as const,
        reason: `当前尝试已取消，阻断工具执行：${toolName}`,
      };
    },
  };
}

export interface InstallStreamCancellationGuardOptions {
  /**
   * - `"modelRuntime"` (default when `session.modelRuntime` is available):
   *   Wraps `session.modelRuntime.streamSimple` & `stream` so `session.agent.streamFunction`
   *   retains its exact reference registered in Pi's internal `runtimeStreamFunctions` WeakMap
   *   (`sdk.js:289-290`), preserving native compaction/summarization auth without pre-resolving API keys.
   * - `"agentStreamFunction"`:
   *   Wraps `session.agent.streamFunction` directly, copying all own string & symbol metadata properties.
   * - `"both"`:
   *   Installs guards on both layers.
   */
  target?: "auto" | "modelRuntime" | "agentStreamFunction" | "both";
}

export interface InstalledStreamCancellationGuard {
  readonly mode: "modelRuntime" | "agentStreamFunction" | "both";
  getBlockedStreamCalls(): number;
  restore(): void;
}

export type StreamGuardTargetSession = {
  agent: Pick<AgentSession["agent"], "streamFunction">;
  modelRuntime?: Pick<ModelRuntime, "streamSimple" | "stream">;
};

/**
 * Installs Gate 2 cancellation protection on a real Pi 1.10.0 `AgentSession`.
 *
 * When the active guard is cancelled (or `options.signal` is already aborted),
 * returns an aborted `AssistantMessageEventStream` immediately WITHOUT calling the
 * wrapped underlying stream function (`underlyingStreamCalls === 0`).
 */
export function installStreamCancellationGuard(
  session: StreamGuardTargetSession,
  guard: AttemptCancellationGuard,
  options?: InstallStreamCancellationGuardOptions,
): InstalledStreamCancellationGuard {
  const requested = options?.target ?? "auto";
  const hasModelRuntime = Boolean(
    session.modelRuntime && typeof session.modelRuntime.streamSimple === "function",
  );
  const mode: "modelRuntime" | "agentStreamFunction" | "both" =
    requested === "auto"
      ? hasModelRuntime
        ? "modelRuntime"
        : "agentStreamFunction"
      : requested;

  let blockedStreamCalls = 0;
  let restored = false;

  const restoreCallbacks: Array<() => void> = [];

  if ((mode === "modelRuntime" || mode === "both") && session.modelRuntime) {
    const runtime = session.modelRuntime;
    const hadOwnStreamSimple = Object.prototype.hasOwnProperty.call(
      runtime,
      "streamSimple",
    );
    const originalStreamSimple = runtime.streamSimple.bind(runtime);
    const originalStreamSimpleDescriptor = Object.getOwnPropertyDescriptor(
      runtime,
      "streamSimple",
    );

    const wrappedStreamSimple = (
      model: Model<Api>,
      context: Context,
      streamOpts?: ModelsSimpleStreamOptions,
    ): AssistantMessageEventStream => {
      if (guard.isCancelled() || streamOpts?.signal?.aborted) {
        blockedStreamCalls += 1;
        return createAbortedAssistantStream(
          model,
          guard.getCancelReason() ??
            "Attempt cancelled before model stream request (R23)",
        );
      }
      const combinedSignal = streamOpts?.signal
        ? AbortSignal.any([streamOpts.signal, guard.signal])
        : guard.signal;
      if (combinedSignal.aborted) {
        blockedStreamCalls += 1;
        return createAbortedAssistantStream(
          model,
          guard.getCancelReason() ??
            "Attempt cancelled before model stream request (R23)",
        );
      }
      return originalStreamSimple(model, context, {
        ...(streamOpts ?? {}),
        signal: combinedSignal,
      });
    };

    const hadOwnStream = Object.prototype.hasOwnProperty.call(runtime, "stream");
    const originalStream = runtime.stream.bind(runtime);
    const originalStreamDescriptor = Object.getOwnPropertyDescriptor(
      runtime,
      "stream",
    );

    const wrappedStream = <TApi extends Api>(
      model: Model<TApi>,
      context: Context,
      streamOpts?: ModelsApiStreamOptions<TApi>,
    ): AssistantMessageEventStream => {
      if (guard.isCancelled() || streamOpts?.signal?.aborted) {
        blockedStreamCalls += 1;
        return createAbortedAssistantStream(
          model,
          guard.getCancelReason() ??
            "Attempt cancelled before model stream request (R23)",
        );
      }
      const combinedSignal = streamOpts?.signal
        ? AbortSignal.any([streamOpts.signal, guard.signal])
        : guard.signal;
      if (combinedSignal.aborted) {
        blockedStreamCalls += 1;
        return createAbortedAssistantStream(
          model,
          guard.getCancelReason() ??
            "Attempt cancelled before model stream request (R23)",
        );
      }
      const mergedOpts = {
        ...(streamOpts ?? {}),
        signal: combinedSignal,
      } as ModelsApiStreamOptions<TApi>;
      return originalStream(model, context, mergedOpts);
    };

    runtime.streamSimple = copyFunctionMetadata(
      runtime.streamSimple,
      wrappedStreamSimple,
    );
    runtime.stream = copyFunctionMetadata(runtime.stream, wrappedStream);

    restoreCallbacks.push(() => {
      if (hadOwnStreamSimple && originalStreamSimpleDescriptor) {
        Object.defineProperty(
          runtime,
          "streamSimple",
          originalStreamSimpleDescriptor,
        );
      } else {
        delete (runtime as { streamSimple?: unknown }).streamSimple;
      }
      if (hadOwnStream && originalStreamDescriptor) {
        Object.defineProperty(runtime, "stream", originalStreamDescriptor);
      } else {
        delete (runtime as { stream?: unknown }).stream;
      }
    });
  }

  if (mode === "agentStreamFunction" || mode === "both") {
    const originalFn = session.agent.streamFunction;
    const baseWrapped = guard.wrapStreamFunction(originalFn);
    const wrappedAgentStream: StreamFn = (model, context, streamOpts) => {
      if (guard.isCancelled() || streamOpts?.signal?.aborted) {
        blockedStreamCalls += 1;
        return createAbortedAssistantStream(
          model,
          guard.getCancelReason() ??
            "Attempt cancelled before model stream request (R23)",
        );
      }
      return baseWrapped(model, context, streamOpts);
    };
    session.agent.streamFunction = copyFunctionMetadata(
      originalFn,
      wrappedAgentStream,
    );
    restoreCallbacks.push(() => {
      session.agent.streamFunction = originalFn;
    });
  }

  return {
    mode,
    getBlockedStreamCalls: () => blockedStreamCalls,
    restore() {
      if (restored) return;
      restored = true;
      for (const fn of restoreCallbacks.reverse()) {
        fn();
      }
    },
  };
}

/**
 * Inline Pi extension enforcing Gate 3 (`tool_call`) and observing `before_agent_start`.
 *
 * NOTE: In real Pi 1.10.0, `before_agent_start` fires BEFORE `preflightResult("started")`
 * and `ExtensionRunner` catches/records thrown extension errors rather than aborting the run.
 * Therefore this extension NEVER throws inside `before_agent_start` to attempt a halt; instead
 * it calls `ctx.abort()` cooperatively and delegates hard blocking to Gate 1 + Gate 2 + Gate 3!
 */
export function createAttemptCancelGuardExtension(
  guard: AttemptCancellationGuard,
  opts?: {
    onBeforeAgentStart?: (info: { cancelled: boolean }) => void;
  },
): InlineExtension {
  return {
    name: "navis-attempt-cancel-guard",
    factory: (pi) => {
      pi.on("before_agent_start", async (_event, ctx) => {
        const cancelled = guard.isCancelled();
        opts?.onBeforeAgentStart?.({ cancelled });
        if (cancelled) {
          // Cooperative abort only (Pi catches extension errors; hard enforcement is Gate 1 + Gate 2 + Gate 3).
          ctx.abort();
        }
      });
      pi.on("tool_call", async (event) => guard.checkToolEntry(event.toolName));
    },
  };
}

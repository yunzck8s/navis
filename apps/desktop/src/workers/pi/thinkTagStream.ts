import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Model,
  type SimpleStreamOptions,
  type TextContent,
  type ThinkingContent,
  type TranscriptContext,
} from "@earendil-works/pi-ai";

const OPEN_TAG = "<think>";
const CLOSE_TAG = "</think>";

export type ThinkTagSegment =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string };

/**
 * Detects local Ollama / vLLM / LM Studio endpoints where reasoning models may emit
 * inline `<think>...</think>` blocks inside standard `delta.content` text streams.
 */
export function isLocalThinkTagProvider(
  provider: string,
  proxyBaseUrl: string,
): boolean {
  const p = provider.trim().toLowerCase();
  if (p === "ollama" || p === "vllm" || p === "lmstudio" || p === "local") {
    return true;
  }
  const url = proxyBaseUrl.trim().toLowerCase();
  return (
    (url.includes("127.0.0.1:11434") ||
      url.includes("localhost:11434") ||
      url.includes("127.0.0.1:8000") ||
      url.includes("localhost:8000")) &&
    !url.includes("/proxy/")
  );
}

function longestPrefixSuffix(text: string, tag: string): number {
  const maxLen = Math.min(text.length, tag.length - 1);
  for (let len = maxLen; len > 0; len--) {
    if (text.endsWith(tag.slice(0, len))) {
      return len;
    }
  }
  return 0;
}

/**
 * Streaming finite-state parser splitting inline `<think>...</think>` markup across
 * arbitrary chunk boundaries into typed `{ kind: "thinking" | "text", text }` segments.
 */
export class ThinkTagStreamParser {
  private inThinking = false;
  private carry = "";

  isInsideThink(): boolean {
    return this.inThinking;
  }

  push(chunk: string): ThinkTagSegment[] {
    if (!chunk) return [];
    const out: ThinkTagSegment[] = [];
    let buf = this.carry + chunk;
    this.carry = "";

    while (buf.length > 0) {
      if (!this.inThinking) {
        const openIdx = buf.indexOf(OPEN_TAG);
        if (openIdx >= 0) {
          if (openIdx > 0) {
            out.push({ kind: "text", text: buf.slice(0, openIdx) });
          }
          buf = buf.slice(openIdx + OPEN_TAG.length);
          this.inThinking = true;
          continue;
        }
        const holdLen = longestPrefixSuffix(buf, OPEN_TAG);
        const emitLen = buf.length - holdLen;
        if (emitLen > 0) {
          out.push({ kind: "text", text: buf.slice(0, emitLen) });
        }
        this.carry = holdLen > 0 ? buf.slice(emitLen) : "";
        break;
      } else {
        const closeIdx = buf.indexOf(CLOSE_TAG);
        if (closeIdx >= 0) {
          if (closeIdx > 0) {
            out.push({ kind: "thinking", text: buf.slice(0, closeIdx) });
          }
          buf = buf.slice(closeIdx + CLOSE_TAG.length);
          this.inThinking = false;
          continue;
        }
        const holdLen = longestPrefixSuffix(buf, CLOSE_TAG);
        const emitLen = buf.length - holdLen;
        if (emitLen > 0) {
          out.push({ kind: "thinking", text: buf.slice(0, emitLen) });
        }
        this.carry = holdLen > 0 ? buf.slice(emitLen) : "";
        break;
      }
    }

    return out;
  }

  flush(): ThinkTagSegment[] {
    if (!this.carry) return [];
    const remaining = this.carry;
    this.carry = "";
    return [{ kind: this.inThinking ? "thinking" : "text", text: remaining }];
  }

  reset(): void {
    this.inThinking = false;
    this.carry = "";
  }
}

export type BaseStreamSimpleFn = (
  model: Model<Api>,
  context: TranscriptContext,
  options?: SimpleStreamOptions,
) => AssistantMessageEventStream;

/**
 * Wraps a Pi `streamSimple` provider function so inline `<think>...</think>` text deltas
 * emitted by local Ollama/DeepSeek models are converted into proper Pi `thinking_start` /
 * `thinking_delta` / `thinking_end` events and `ThinkingContent` blocks.
 */
export function wrapStreamSimpleWithThinkTagExtractor(
  baseStreamSimple: BaseStreamSimpleFn,
): BaseStreamSimpleFn {
  return (model, context, options) => {
    const inner = baseStreamSimple(model, context, options);
    const outer = createAssistantMessageEventStream();

    void (async () => {
      const parser = new ThinkTagStreamParser();
      let livePartial: AssistantMessage | null = null;
      let activeKind: "text" | "thinking" | null = null;
      let activeIndex = -1;
      let started = false;

      const ensurePartial = (src: AssistantMessage): AssistantMessage => {
        if (!livePartial) {
          livePartial = {
            ...src,
            content: [],
          };
        } else {
          livePartial.usage = src.usage;
          livePartial.stopReason = src.stopReason;
          livePartial.errorMessage = src.errorMessage;
          livePartial.responseId = src.responseId;
          livePartial.responseModel = src.responseModel;
        }
        return livePartial;
      };

      const closeActiveBlock = () => {
        if (!livePartial || activeKind === null || activeIndex < 0) return;
        const block = livePartial.content[activeIndex];
        if (activeKind === "thinking" && block && block.type === "thinking") {
          outer.push({
            type: "thinking_end",
            contentIndex: activeIndex,
            content: block.thinking,
            partial: livePartial,
          });
        } else if (activeKind === "text" && block && block.type === "text") {
          outer.push({
            type: "text_end",
            contentIndex: activeIndex,
            content: block.text,
            partial: livePartial,
          });
        }
        activeKind = null;
        activeIndex = -1;
      };

      const emitSegments = (segments: ThinkTagSegment[]) => {
        if (!livePartial) return;
        for (const seg of segments) {
          if (!seg.text) continue;
          if (activeKind !== seg.kind) {
            closeActiveBlock();
            activeKind = seg.kind;
            if (seg.kind === "thinking") {
              const block: ThinkingContent = { type: "thinking", thinking: "" };
              activeIndex = livePartial.content.push(block) - 1;
              outer.push({
                type: "thinking_start",
                contentIndex: activeIndex,
                partial: livePartial,
              });
            } else {
              const block: TextContent = { type: "text", text: "" };
              activeIndex = livePartial.content.push(block) - 1;
              outer.push({
                type: "text_start",
                contentIndex: activeIndex,
                partial: livePartial,
              });
            }
          }
          const block = livePartial.content[activeIndex];
          if (seg.kind === "thinking" && block && block.type === "thinking") {
            block.thinking += seg.text;
            outer.push({
              type: "thinking_delta",
              contentIndex: activeIndex,
              delta: seg.text,
              partial: livePartial,
            });
          } else if (seg.kind === "text" && block && block.type === "text") {
            block.text += seg.text;
            outer.push({
              type: "text_delta",
              contentIndex: activeIndex,
              delta: seg.text,
              partial: livePartial,
            });
          }
        }
      };

      try {
        for await (const ev of inner) {
          if (ev.type === "start") {
            started = true;
            const partial = ensurePartial(ev.partial);
            outer.push({ type: "start", partial });
          } else if (ev.type === "text_start") {
            ensurePartial(ev.partial);
            // Deferred until actual segments arrive so empty text blocks aren't created before <think>
          } else if (ev.type === "text_delta") {
            ensurePartial(ev.partial);
            emitSegments(parser.push(ev.delta));
          } else if (ev.type === "text_end") {
            ensurePartial(ev.partial);
            emitSegments(parser.flush());
            closeActiveBlock();
            parser.reset();
          } else if (ev.type === "thinking_start") {
            ensurePartial(ev.partial);
            closeActiveBlock();
            const block: ThinkingContent = { type: "thinking", thinking: "" };
            activeKind = "thinking";
            activeIndex = livePartial!.content.push(block) - 1;
            outer.push({
              type: "thinking_start",
              contentIndex: activeIndex,
              partial: livePartial!,
            });
          } else if (ev.type === "thinking_delta") {
            ensurePartial(ev.partial);
            if (activeKind !== "thinking" || activeIndex < 0) {
              closeActiveBlock();
              const block: ThinkingContent = { type: "thinking", thinking: "" };
              activeKind = "thinking";
              activeIndex = livePartial!.content.push(block) - 1;
              outer.push({
                type: "thinking_start",
                contentIndex: activeIndex,
                partial: livePartial!,
              });
            }
            const blk = livePartial!.content[activeIndex];
            if (blk && blk.type === "thinking") {
              blk.thinking += ev.delta;
            }
            outer.push({
              type: "thinking_delta",
              contentIndex: activeIndex,
              delta: ev.delta,
              partial: livePartial!,
            });
          } else if (ev.type === "thinking_end") {
            ensurePartial(ev.partial);
            closeActiveBlock();
          } else if (ev.type === "toolcall_start") {
            ensurePartial(ev.partial);
            emitSegments(parser.flush());
            closeActiveBlock();
            const srcBlock = ev.partial.content[ev.contentIndex];
            const idx =
              livePartial!.content.push(
                srcBlock && srcBlock.type === "toolCall"
                  ? { ...srcBlock }
                  : { type: "toolCall", id: "", name: "", arguments: {} },
              ) - 1;
            outer.push({
              type: "toolcall_start",
              contentIndex: idx,
              partial: livePartial!,
            });
          } else if (ev.type === "toolcall_delta") {
            ensurePartial(ev.partial);
            const idx = livePartial!.content.length - 1;
            outer.push({
              type: "toolcall_delta",
              contentIndex: Math.max(0, idx),
              delta: ev.delta,
              partial: livePartial!,
            });
          } else if (ev.type === "toolcall_end") {
            ensurePartial(ev.partial);
            const idx = Math.max(0, livePartial!.content.length - 1);
            livePartial!.content[idx] = ev.toolCall;
            outer.push({
              type: "toolcall_end",
              contentIndex: idx,
              toolCall: ev.toolCall,
              partial: livePartial!,
            });
          } else if (ev.type === "done") {
            const partial = ensurePartial(ev.message);
            emitSegments(parser.flush());
            closeActiveBlock();
            const finalMessage: AssistantMessage = {
              ...ev.message,
              content:
                partial.content.length > 0
                  ? [...partial.content]
                  : ev.message.content,
            };
            outer.push({
              type: "done",
              reason: ev.reason,
              message: finalMessage,
            });
            outer.end(finalMessage);
            return;
          } else if (ev.type === "error") {
            const partial = ensurePartial(ev.error);
            emitSegments(parser.flush());
            closeActiveBlock();
            const errMessage: AssistantMessage = {
              ...ev.error,
              content:
                partial.content.length > 0
                  ? [...partial.content]
                  : ev.error.content,
            };
            outer.push({
              type: "error",
              reason: ev.reason,
              error: errMessage,
            });
            outer.end(errMessage);
            return;
          }
        }
      } catch (err) {
        const snapshot = livePartial as AssistantMessage | null;
        const errMessage: AssistantMessage = snapshot
          ? {
              ...snapshot,
              stopReason: "error",
              errorMessage: err instanceof Error ? err.message : String(err),
            }
          : {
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
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              },
              stopReason: "error",
              errorMessage: err instanceof Error ? err.message : String(err),
              timestamp: Date.now(),
            };
        if (!started) {
          outer.push({ type: "error", reason: "error", error: errMessage });
        } else {
          outer.push({ type: "error", reason: "error", error: errMessage });
        }
        outer.end(errMessage);
      }
    })();

    return outer;
  };
}

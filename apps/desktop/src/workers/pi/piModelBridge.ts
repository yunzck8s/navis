import {
  InMemoryCredentialStore,
  type Api,
  type AssistantMessage,
  type Model,
  type OpenAICompletionsCompat,
} from "@earendil-works/pi-ai";
import { streamSimple as streamOpenAICompletionsSimple } from "@earendil-works/pi-ai/api/openai-completions";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import {
  ModelRuntime,
  type ModelRoute,
  type ModelRouteRequest,
  type VirtualModelDefinition,
} from "@earendil-works/pi-coding-agent";
import type { ModelProtocol, ThinkingEffortLevel } from "@navis/ipc-contract";
import type { LeasedModelEndpoint } from "../workerMessages.js";
import {
  isLocalThinkTagProvider,
  wrapStreamSimpleWithThinkTagExtractor,
} from "./thinkTagStream.js";

export const KEYLESS_LOCAL_MODEL_SENTINEL = "navis-local-no-key";

export function mapNavisProtocolToPiApi(protocol: ModelProtocol): Api {
  switch (protocol) {
    case "anthropic":
      return "anthropic-messages";
    case "openai-responses":
      return "openai-responses";
    case "openai-chat":
      return "openai-completions";
    case "google":
      return "google-generative-ai";
    default: {
      const exhaustive: never = protocol;
      throw new Error(`Unsupported Navis model protocol: ${String(exhaustive)}`);
    }
  }
}

export function mapNavisThinkingEffortToPiLevel(
  thinkingEnabled: boolean,
  effort: ThinkingEffortLevel,
): ThinkingLevel {
  if (!thinkingEnabled || effort === "off") return "off";
  switch (effort) {
    case "min":
      return "minimal";
    case "low":
      return "low";
    case "med":
      return "medium";
    case "high":
      return "high";
    case "max":
      return "max";
  }
}

export function resolveDefaultMaxContextSize(
  endpoint: LeasedModelEndpoint,
): number {
  if (
    endpoint.modelSpec?.maxContextSize &&
    endpoint.modelSpec.maxContextSize > 0
  ) {
    return endpoint.modelSpec.maxContextSize;
  }
  const m = endpoint.model.trim().toLowerCase();
  if (m.includes("gemini")) return 1_000_000;
  if (m.includes("claude")) return 200_000;
  if (m.includes("gpt-5") || m.includes("o3") || m.includes("o4")) {
    return 200_000;
  }
  return 128_000;
}

export function buildOpenAICompletionsCompat(
  endpoint: LeasedModelEndpoint,
): OpenAICompletionsCompat {
  const p = endpoint.provider.trim().toLowerCase();
  if (p === "qwen" || p === "dashscope") {
    return {
      thinkingFormat: "qwen",
      supportsUsageInStreaming: true,
      requiresReasoningContentOnAssistantMessages: true,
    };
  }
  if (p === "deepseek") {
    return {
      thinkingFormat: "deepseek",
      supportsUsageInStreaming: true,
      requiresReasoningContentOnAssistantMessages: true,
    };
  }
  if (p === "zhipu" || p === "glm" || p === "zai") {
    return {
      thinkingFormat: "zai",
      zaiToolStream: true,
      supportsUsageInStreaming: true,
    };
  }
  return {
    thinkingFormat: "openai",
    supportsReasoningEffort: true,
    supportsUsageInStreaming: true,
  };
}

export function estimateTurnCostUsd(
  provider: string,
  model: string,
  inputTokens: number,
  outputTokens: number,
  cacheReadTokens = 0,
): number {
  const p = provider.trim().toLowerCase();
  const m = model.trim().toLowerCase();
  if (p === "ollama" || p === "vllm" || m.includes("local")) {
    return 0;
  }

  let inputPerM = 3.0;
  let outputPerM = 15.0;
  let cachePerM = 0.3;

  if (m.includes("opus")) {
    inputPerM = 15.0;
    outputPerM = 75.0;
    cachePerM = 1.5;
  } else if (m.includes("haiku")) {
    inputPerM = 0.8;
    outputPerM = 4.0;
    cachePerM = 0.08;
  } else if (m.includes("sonnet") || m.includes("claude")) {
    inputPerM = 3.0;
    outputPerM = 15.0;
    cachePerM = 0.3;
  } else if (m.includes("gpt-5") || m.includes("o3") || m.includes("codex")) {
    inputPerM = 2.5;
    outputPerM = 10.0;
    cachePerM = 0.25;
  } else if (m.includes("gpt-4o-mini")) {
    inputPerM = 0.15;
    outputPerM = 0.6;
    cachePerM = 0.075;
  } else if (m.includes("gemini") && m.includes("flash")) {
    inputPerM = 0.3;
    outputPerM = 2.5;
    cachePerM = 0.03;
  } else if (m.includes("gemini")) {
    inputPerM = 1.25;
    outputPerM = 10.0;
    cachePerM = 0.125;
  } else if (m.includes("deepseek")) {
    inputPerM = 0.27;
    outputPerM = 1.1;
    cachePerM = 0.07;
  } else if (m.includes("kimi") || m.includes("moonshot")) {
    inputPerM = 0.6;
    outputPerM = 2.5;
    cachePerM = 0.15;
  } else if (m.includes("glm")) {
    inputPerM = 0.5;
    outputPerM = 2.0;
    cachePerM = 0.1;
  } else if (m.includes("qwen")) {
    inputPerM = 0.4;
    outputPerM = 1.6;
    cachePerM = 0.1;
  } else if (m.includes("minimax")) {
    inputPerM = 0.4;
    outputPerM = 1.6;
    cachePerM = 0.1;
  }

  const nonCachedInput = Math.max(0, inputTokens - cacheReadTokens);
  return (
    (nonCachedInput * inputPerM +
      outputTokens * outputPerM +
      cacheReadTokens * cachePerM) /
    1_000_000
  );
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

export function normalizeBaseUrlForPiApi(api: Api, proxyBaseUrl: string): string {
  const clean = stripTrailingSlash(proxyBaseUrl.trim());
  if (api === "google-generative-ai") {
    return /\/v1beta$/i.test(clean) ? clean : `${clean}/v1beta`;
  }
  return clean;
}

/**
 * Classifies whether a failed assistant response is eligible for cross-provider
 * fallback routing (429 / 503 / 5xx / network errors — NEVER aborted, 400 bad request,
 * or context overflow).
 */
export function isFallbackEligibleError(failed?: AssistantMessage): boolean {
  if (!failed) return false;
  if (failed.stopReason === "aborted") return false;
  const msg = (failed.errorMessage ?? "").toLowerCase();
  if (!msg) return false;
  if (
    /context.?length|context.?window|too many tokens|maximum context|prompt is too long|invalid_request|bad request|\b400\b|\b401\b|\b403\b/.test(
      msg,
    )
  ) {
    return false;
  }
  return /\b(429|500|502|503|504|529)\b|rate.?limit|overloaded|service.?unavailable|temporarily.?unavailable|econnreset|econnrefused|etimedout|socket.?hang.?up|fetch failed|network/.test(
    msg,
  );
}

export interface CrossProviderFallbackState {
  activeFallbackIndex: number;
  lastFailoverAt?: number;
}

export interface RegisterCrossProviderFallbackOptions {
  routerId: string;
  primaryModel: Model<Api>;
  fallbackProfileIds: readonly string[];
  acquireFallbackEndpoint: (
    profileId: string,
    signal?: AbortSignal,
  ) => Promise<LeasedModelEndpoint>;
  headerSessionId?: string;
  cooldownMs?: number;
}

/**
 * R20: Task/session-isolated in-memory `ModelRuntime` + `InMemoryCredentialStore`.
 *
 * Every main session and every concurrent subagent MUST instantiate its own
 * `NavisLeaseModelManager` via `createScopedLeaseModelManager(taskScope)` so
 * concurrent tasks sharing the same `profileId` NEVER overwrite each other's
 * lease tokens, `X-Navis-Session-Id` headers, or Go `token_usage` attribution.
 */
export class NavisLeaseModelManager {
  readonly taskScope: string;
  private readonly credentials = new InMemoryCredentialStore();
  private readonly leases = new Map<string, LeasedModelEndpoint>();
  /** R21: Tracks ALL real lease tokens ever issued in this scope (initial, rotated, fallback). */
  private readonly issuedLeaseTokens = new Set<string>();
  private runtime: ModelRuntime | undefined;
  private disposed = false;

  constructor(taskScope: string) {
    if (!taskScope.trim()) {
      throw new Error("NavisLeaseModelManager requires a non-empty taskScope");
    }
    this.taskScope = taskScope;
  }

  private recordIssuedToken(token: string | undefined): void {
    const trimmed = token?.trim();
    if (trimmed && trimmed !== KEYLESS_LOCAL_MODEL_SENTINEL) {
      this.issuedLeaseTokens.add(trimmed);
    }
  }

  /** Returns all real lease tokens issued for this `taskScope` (initial + rotated + fallback). */
  getIssuedLeaseTokens(): string[] {
    return Array.from(this.issuedLeaseTokens);
  }

  async init(): Promise<ModelRuntime> {
    if (this.disposed) {
      throw new Error(
        `Cannot initialize disposed NavisLeaseModelManager (${this.taskScope})`,
      );
    }
    this.runtime = await ModelRuntime.create({
      credentials: this.credentials,
      modelsPath: null,
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    return this.runtime;
  }

  getRuntime(): ModelRuntime {
    if (this.disposed || !this.runtime) {
      throw new Error(
        `NavisLeaseModelManager (${this.taskScope}) is not initialized or already disposed`,
      );
    }
    return this.runtime;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  /**
   * Registers or updates a leased model endpoint strictly inside this taskScope's
   * isolated `ModelRuntime` and `InMemoryCredentialStore`.
   */
  async upsertLeasedEndpoint(
    endpoint: LeasedModelEndpoint,
    headerSessionId: string = this.taskScope,
  ): Promise<Model<Api>> {
    const runtime = this.getRuntime();
    const providerId = `navis:${endpoint.profileId}`;
    const api = mapNavisProtocolToPiApi(endpoint.protocol);
    const baseUrl = normalizeBaseUrlForPiApi(api, endpoint.proxyBaseUrl);
    const leaseToken =
      endpoint.leaseToken.trim() || KEYLESS_LOCAL_MODEL_SENTINEL;

    this.leases.set(providerId, { ...endpoint, leaseToken });
    this.recordIssuedToken(leaseToken);

    const caps = endpoint.modelSpec?.capabilities;
    const supportsVision = caps ? caps.includes("vision") : true;
    // M4 rejects both explicit disabled thinking and fixed token budgets.
    // Let the service choose its default when no effort was requested.
    const adaptiveOnly =
      api === "anthropic-messages" &&
      /^MiniMax-M4(?:-highspeed)?$/i.test(endpoint.model);
    const supportsReasoning = Boolean(
      adaptiveOnly ||
      caps?.includes("thinking") ||
        (endpoint.modelSpec?.supportedEfforts?.length ?? 0) > 0,
    );
    const contextWindow = resolveDefaultMaxContextSize(endpoint);
    const maxTokens = 16_384;
    const useThinkTagWrapper =
      api === "openai-completions" &&
      isLocalThinkTagProvider(endpoint.provider, endpoint.proxyBaseUrl);

    runtime.registerProvider(providerId, {
      name: `Navis (${endpoint.provider})`,
      baseUrl,
      api,
      apiKey: leaseToken,
      ...(useThinkTagWrapper
        ? {
            streamSimple: wrapStreamSimpleWithThinkTagExtractor((m, ctx, o) =>
              streamOpenAICompletionsSimple(
                m as Model<"openai-completions">,
                ctx,
                o,
              ),
            ),
          }
        : {}),
      headers: {
        "X-Navis-Session-Id": headerSessionId,
      },
      models: [
        {
          id: endpoint.model,
          name: endpoint.modelSpec?.displayName ?? endpoint.model,
          api,
          baseUrl,
          reasoning: supportsReasoning,
          input: supportsVision ? ["text", "image"] : ["text"],
          cost: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
          },
          contextWindow,
          maxTokens,
          ...(adaptiveOnly
            ? { thinkingLevelMap: { off: null }, compat: { forceAdaptiveThinking: true } }
            : {}),
          ...(api === "openai-completions"
            ? { compat: buildOpenAICompletionsCompat(endpoint) }
            : {}),
        },
      ],
    });

    await runtime.setRuntimeApiKey(providerId, leaseToken);

    const model = runtime.getPhysicalModel(providerId, endpoint.model);
    if (!model) {
      throw new Error(
        `Failed to register Pi model ${providerId}/${endpoint.model}`,
      );
    }
    return model;
  }

  /**
   * Registers a Pi 1.10.0 VirtualModel router (`navis-router/<routerId>`) that routes
   * normal turns to `primaryModel` and dynamically acquires fallback profile leases
   * on 429 / 503 / 5xx retries (recording all fallback tokens in `issuedLeaseTokens` for R21).
   */
  registerCrossProviderFallbackRouter(
    opts: RegisterCrossProviderFallbackOptions,
  ): Model<Api> {
    const runtime = this.getRuntime();
    const cooldownMs = opts.cooldownMs ?? 60_000;
    const fallbackModels = new Map<string, Model<Api>>();
    const fallbackIds = opts.fallbackProfileIds.filter((id) => id.trim().length > 0);

    const virtualDef: VirtualModelDefinition<CrossProviderFallbackState> = {
      provider: "navis-router",
      id: opts.routerId,
      name: `Navis Router (${opts.primaryModel.id})`,
      thinkingLevels: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
      contextWindow: opts.primaryModel.contextWindow,
      maxTokens: opts.primaryModel.maxTokens,
      input: opts.primaryModel.input,
      route: async (
        request: ModelRouteRequest<CrossProviderFallbackState>,
      ): Promise<ModelRoute<CrossProviderFallbackState>> => {
        const prevState: CrossProviderFallbackState = request.state ?? {
          activeFallbackIndex: -1,
        };

        if (
          request.reason === "retry" &&
          isFallbackEligibleError(request.failed?.message)
        ) {
          const nextIdx = prevState.activeFallbackIndex + 1;
          if (nextIdx < fallbackIds.length) {
            const profileId = fallbackIds[nextIdx]!;
            let fbModel = fallbackModels.get(profileId);
            if (!fbModel) {
              const fbEndpoint = await opts.acquireFallbackEndpoint(
                profileId,
                request.signal,
              );
              fbModel = await this.upsertLeasedEndpoint(
                fbEndpoint,
                opts.headerSessionId ?? this.taskScope,
              );
              fallbackModels.set(profileId, fbModel);
            }
            return {
              model: fbModel,
              thinkingLevel: request.thinkingLevel,
              state: {
                activeFallbackIndex: nextIdx,
                lastFailoverAt: Date.now(),
              },
            };
          }
        }

        // Reuse active fallback during cooldown window
        if (
          prevState.activeFallbackIndex >= 0 &&
          prevState.activeFallbackIndex < fallbackIds.length &&
          prevState.lastFailoverAt &&
          Date.now() - prevState.lastFailoverAt < cooldownMs
        ) {
          const activeProfileId = fallbackIds[prevState.activeFallbackIndex]!;
          const cached = fallbackModels.get(activeProfileId);
          if (cached) {
            return {
              model: cached,
              thinkingLevel: request.thinkingLevel,
              state: prevState,
            };
          }
        }

        return {
          model: opts.primaryModel,
          thinkingLevel: request.thinkingLevel,
          state: { activeFallbackIndex: -1 },
        };
      },
    };
    runtime.registerVirtualModel(virtualDef as VirtualModelDefinition);

    const virtualModel = runtime.getModel("navis-router", opts.routerId);
    if (!virtualModel) {
      throw new Error(
        `Failed to register virtual fallback router navis-router/${opts.routerId}`,
      );
    }
    return virtualModel;
  }

  /**
   * Rotates a profile's lease token inside this taskScope ONLY, while preserving both
   * old and new tokens in `issuedLeaseTokens` for complete R21 cleanup.
   */
  async rotateLeaseToken(
    profileId: string,
    newLeaseToken: string,
  ): Promise<void> {
    if (this.disposed || !this.runtime) return;
    const providerId = `navis:${profileId}`;
    const prev = this.leases.get(providerId);
    if (prev) {
      this.leases.set(providerId, { ...prev, leaseToken: newLeaseToken });
    }
    this.recordIssuedToken(newLeaseToken);
    await this.runtime.setRuntimeApiKey(providerId, newLeaseToken);
  }

  /**
   * Revokes/removes a single profile's runtime credential in THIS taskScope only.
   */
  async revokeProfileCredential(profileId: string): Promise<void> {
    if (this.disposed || !this.runtime) return;
    const providerId = `navis:${profileId}`;
    await this.runtime.removeRuntimeApiKey(providerId);
    this.runtime.unregisterProvider(providerId);
    this.leases.delete(providerId);
  }

  /**
   * Clears all runtime credentials & providers owned by this taskScope.
   * Note: `issuedLeaseTokens` remains readable afterwards so `finally` revocation
   * can still revoke every token ever issued for this scope on the server!
   */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    const runtime = this.runtime;
    if (runtime) {
      for (const providerId of Array.from(this.leases.keys())) {
        try {
          await runtime.removeRuntimeApiKey(providerId);
        } catch {
          // Best-effort local in-memory cleanup; server revocation is tracked separately.
        }
        try {
          runtime.unregisterProvider(providerId);
        } catch {
          // Ignore unregister failure during teardown.
        }
      }
    }
    this.leases.clear();
  }
}

export async function createScopedLeaseModelManager(
  taskScope: string,
): Promise<NavisLeaseModelManager> {
  const manager = new NavisLeaseModelManager(taskScope);
  await manager.init();
  return manager;
}

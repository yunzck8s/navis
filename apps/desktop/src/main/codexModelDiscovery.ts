import { spawn } from "node:child_process";
import readline from "node:readline";
import type {
  FetchProfileModelsResult,
  ModelCapabilitySpec,
  ThinkingEffortLevel,
} from "@navis/ipc-contract";
import { resolveCodexBinary } from "../workers/cliBinaryResolver.js";
import { buildChildSpawnEnv } from "../workers/cliSpawnHostWorker.js";
import { buildCodexAppServerArgs } from "../workers/protocol/codexAppServerProtocol.js";
import { enrichModelSpec, getCuratedModelsForProvider } from "./modelCatalog.js";

const EFFORT_MAP: Record<string, ThinkingEffortLevel> = {
  none: "off",
  off: "off",
  minimal: "min",
  min: "min",
  low: "low",
  medium: "med",
  med: "med",
  high: "high",
  xhigh: "max",
  max: "max",
};

interface CodexModelRaw {
  id?: unknown;
  model?: unknown;
  slug?: unknown;
  name?: unknown;
  displayName?: unknown;
  display_name?: unknown;
  supportedReasoningEfforts?: unknown;
  defaultReasoningEffort?: unknown;
  inputModalities?: unknown;
  contextWindow?: unknown;
  maxContextSize?: unknown;
}

export function mapCodexReasoningEffort(raw: unknown): ThinkingEffortLevel | null {
  if (typeof raw === "string") {
    return EFFORT_MAP[raw.trim().toLowerCase()] ?? null;
  }
  if (raw && typeof raw === "object" && "reasoningEffort" in raw) {
    const val = (raw as { reasoningEffort?: unknown }).reasoningEffort;
    if (typeof val === "string") {
      return EFFORT_MAP[val.trim().toLowerCase()] ?? null;
    }
  }
  return null;
}

export function mapCodexModelListPayload(result: unknown): ModelCapabilitySpec[] {
  const data =
    result && typeof result === "object" && "data" in result
      ? (result as { data?: unknown }).data
      : Array.isArray(result)
        ? result
        : [];
  if (!Array.isArray(data)) return [];

  const seen = new Set<string>();
  const out: ModelCapabilitySpec[] = [];

  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const raw = item as CodexModelRaw;
    const id =
      typeof raw.id === "string"
        ? raw.id.trim()
        : typeof raw.model === "string"
          ? raw.model.trim()
          : typeof raw.slug === "string"
            ? raw.slug.trim()
            : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);

    const displayName =
      typeof raw.displayName === "string"
        ? raw.displayName.trim()
        : typeof raw.display_name === "string"
          ? raw.display_name.trim()
          : typeof raw.name === "string"
            ? raw.name.trim()
            : undefined;

    const rawEfforts = Array.isArray(raw.supportedReasoningEfforts)
      ? raw.supportedReasoningEfforts
      : [];
    const supportedEfforts = Array.from(
      new Set(
        rawEfforts
          .map(mapCodexReasoningEffort)
          .filter((e): e is ThinkingEffortLevel => e !== null),
      ),
    );
    const defaultEffort =
      mapCodexReasoningEffort(raw.defaultReasoningEffort) ?? undefined;

    const modalities = Array.isArray(raw.inputModalities)
      ? raw.inputModalities.map((m) => String(m).toLowerCase())
      : [];
    const capabilities: ModelCapabilitySpec["capabilities"] = [
      ...(supportedEfforts.some((e) => e !== "off") ? (["thinking"] as const) : []),
      "tools",
      "coding",
      ...(modalities.includes("image") ? (["vision"] as const) : []),
    ];

    const ctxVal =
      typeof raw.maxContextSize === "number"
        ? raw.maxContextSize
        : typeof raw.contextWindow === "number"
          ? raw.contextWindow
          : undefined;

    out.push(
      enrichModelSpec(id, {
        displayName,
        maxContextSize: ctxVal && ctxVal > 0 ? Math.round(ctxVal) : undefined,
        supportedEfforts:
          supportedEfforts.length > 0 ? supportedEfforts : undefined,
        defaultEffort,
        capabilities: Array.from(new Set(capabilities)),
      }),
    );
  }
  return out;
}

/**
 * Discovers real available models and supported reasoning efforts for the user's
 * official ChatGPT/Codex CLI subscription by running a short-lived
 * `codex app-server --stdio` JSON-RPC 2.0 `model/list` request.
 *
 * ADR-0001 compliance: NEVER reads or scrapes `~/.codex/auth.json`.
 */
export async function discoverCodexSubscriptionModels(opts?: {
  timeoutMs?: number;
  codexBinPath?: string;
}): Promise<FetchProfileModelsResult> {
  const start = Date.now();
  const launch = resolveCodexBinary(opts?.codexBinPath);
  if (!launch) {
    const fallback = getCuratedModelsForProvider("codex");
    return {
      ok: true,
      source: "curated-catalog",
      models: fallback,
      probeSteps: [],
      latencyMs: Date.now() - start,
      message: "未在本机 PATH 检测到 Codex CLI，暂展示最新推荐 Codex 模型目录。",
      syncedAt: new Date().toISOString(),
    };
  }

  const timeoutMs = opts?.timeoutMs ?? 8000;
  const cliArgs = buildCodexAppServerArgs({});

  return new Promise((resolve) => {
    let settled = false;
    const child = spawn(launch.command, [...launch.prefixArgs, ...cliArgs], {
      env: buildChildSpawnEnv(process.env, {}, [
        "OPENAI_API_KEY",
        "OPENAI_BASE_URL",
      ]),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const cleanup = () => {
      clearTimeout(timer);
      try {
        rl.close();
      } catch {
        // ignore
      }
      try {
        child.stdin.end();
      } catch {
        // ignore
      }
      if (!child.killed) {
        try {
          child.kill();
        } catch {
          // ignore
        }
      }
    };

    const finish = (res: FetchProfileModelsResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(res);
    };

    const timer = setTimeout(() => {
      const fallback = getCuratedModelsForProvider("codex");
      finish({
        ok: true,
        source: "curated-catalog",
        models: fallback,
        probeSteps: [],
        latencyMs: Date.now() - start,
        message: "Codex app-server model/list 超时，已使用内置推荐目录。",
        syncedAt: new Date().toISOString(),
      });
    }, timeoutMs);

    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        return;
      }

      if (msg.id === 1) {
        if (msg.error) {
          const fallback = getCuratedModelsForProvider("codex");
          finish({
            ok: true,
            source: "curated-catalog",
            models: fallback,
            probeSteps: [],
            latencyMs: Date.now() - start,
            message: "Codex initialize 返回异常，已使用内置推荐目录。",
            syncedAt: new Date().toISOString(),
          });
          return;
        }
        // Handshake initialized + request model/list
        child.stdin.write(
          `${JSON.stringify({ jsonrpc: "2.0", method: "initialized" })}\n`,
        );
        child.stdin.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "model/list",
            params: { includeHidden: false },
          })}\n`,
        );
        return;
      }

      if (msg.id === 2) {
        const syncedAt = new Date().toISOString();
        if (msg.error) {
          const fallback = getCuratedModelsForProvider("codex");
          finish({
            ok: true,
            source: "curated-catalog",
            models: fallback,
            probeSteps: [],
            latencyMs: Date.now() - start,
            message: "Codex model/list 暂不可用，已使用内置推荐目录。",
            syncedAt,
          });
          return;
        }
        const mapped = mapCodexModelListPayload(msg.result);
        const models =
          mapped.length > 0 ? mapped : getCuratedModelsForProvider("codex");
        finish({
          ok: true,
          source: mapped.length > 0 ? "codex-app-server" : "curated-catalog",
          models,
          probeSteps: [
            {
              url: "codex app-server --stdio (model/list)",
              ok: mapped.length > 0,
            },
          ],
          latencyMs: Date.now() - start,
          message:
            mapped.length > 0
              ? `已通过官方 Codex app-server 同步 ${mapped.length} 个模型与思考强度能力。`
              : "Codex app-server 返回空列表，已使用内置推荐目录。",
          syncedAt,
        });
      }
    });

    child.on("error", () => {
      const fallback = getCuratedModelsForProvider("codex");
      finish({
        ok: true,
        source: "curated-catalog",
        models: fallback,
        probeSteps: [],
        latencyMs: Date.now() - start,
        message: "启动 Codex CLI 失败，已展示内置推荐目录。",
        syncedAt: new Date().toISOString(),
      });
    });

    child.on("close", () => {
      if (!settled) {
        const fallback = getCuratedModelsForProvider("codex");
        finish({
          ok: true,
          source: "curated-catalog",
          models: fallback,
          probeSteps: [],
          latencyMs: Date.now() - start,
          message: "Codex 进程提前退出，已展示内置推荐目录。",
          syncedAt: new Date().toISOString(),
        });
      }
    });

    // Trigger JSON-RPC initialize
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          clientInfo: {
            name: "navis",
            title: "Navis Cowork",
            version: "0.2.0",
          },
        },
      })}\n`,
    );
  });
}

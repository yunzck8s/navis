import { useEffect, useRef, useState } from "react";
import { ChevronRight, CircleStop, KeyRound, Send, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { runTurn, type HarnessEvent } from "@/lib/ai-client";
import { cn } from "@/lib/utils";
import { ModelService } from "../../../bindings/github.com/yunzck8s/navis/internal/desktop/bindings";
import type { ProfileSummary } from "../../../bindings/github.com/yunzck8s/navis/internal/llmproxy";

type Item =
  | { type: "user"; text: string }
  | { type: "session"; model?: string; mcp?: string; harness?: string }
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool"; id?: string; name?: string; input?: unknown; output?: string; isError?: boolean }
  | { type: "done"; durationMs?: number; costUsd?: number; isError?: boolean }
  | { type: "error"; text: string };

const HARNESSES = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "OpenAI Codex" },
];

/** Folds a harness event into the transcript. */
function reduce(items: Item[], e: HarnessEvent): Item[] {
  const last = items[items.length - 1];
  switch (e.kind) {
    case "session":
      return [...items, { type: "session", model: e.model, mcp: e.mcpStatus, harness: e.harness }];
    case "text_delta":
      if (last?.type === "text") return [...items.slice(0, -1), { type: "text", text: last.text + (e.text ?? "") }];
      return [...items, { type: "text", text: e.text ?? "" }];
    case "text":
      return [...items, { type: "text", text: e.text ?? "" }];
    case "thinking":
      if (last?.type === "thinking") return [...items.slice(0, -1), { type: "thinking", text: last.text + (e.text ?? "") }];
      return [...items, { type: "thinking", text: e.text ?? "" }];
    case "tool_call":
      return [...items, { type: "tool", id: e.toolId, name: e.tool, input: e.input }];
    case "tool_result":
      return items.map((it) => (it.type === "tool" && it.id === e.toolId ? { ...it, output: e.output, isError: e.isError } : it));
    case "done":
      return [...items, { type: "done", durationMs: e.durationMs, costUsd: e.costUsd, isError: e.isError }];
    case "error":
      return [...items, { type: "error", text: e.text ?? "" }];
  }
}

function ToolCard({ item }: { item: Extract<Item, { type: "tool" }> }) {
  return (
    <details className="group rounded-md border bg-muted/30 text-xs">
      <summary className="flex cursor-default list-none items-center gap-2 px-3 py-2">
        <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" />
        <Wrench className="size-3.5 text-muted-foreground" />
        <span className="font-mono">{item.name?.replace(/^mcp__navis__/, "navis · ")}</span>
        <span className={cn("ml-auto", item.output === undefined ? "text-muted-foreground" : item.isError ? "text-destructive" : "text-emerald-400")}>
          {item.output === undefined ? "执行中…" : item.isError ? "失败" : "完成"}
        </span>
      </summary>
      <div className="space-y-2 border-t px-3 py-2 font-mono select-text">
        <pre className="whitespace-pre-wrap text-muted-foreground">{JSON.stringify(item.input, null, 2)}</pre>
        {item.output !== undefined && <pre className="max-h-60 overflow-auto whitespace-pre-wrap">{item.output}</pre>}
      </div>
    </details>
  );
}

/** Phase 0 AI panel: one harness turn at a time, streamed from the local data plane. */
export function AiPanel() {
  const [harness, setHarness] = useState("claude");
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
  const [profileId, setProfileId] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [prompt, setPrompt] = useState("调用 mock_list_pods 查看 prod 命名空间，告诉我哪个 Pod 异常。");
  const [items, setItems] = useState<Item[]>([]);
  const [running, setRunning] = useState(false);
  const cancel = useRef<(() => void) | null>(null);

  useEffect(() => {
    ModelService.ListProfiles().then((list) => setProfiles(list ?? [])).catch(() => {});
  }, []);

  const selectedProfile = profiles.find((p) => p.id === profileId);

  const onHarnessChange = (next: string) => {
    setHarness(next);
    if (next === "codex") setProfileId("");
  };

  const saveKey = async () => {
    const key = apiKeyInput.trim();
    if (!selectedProfile || !key) return;
    const updated = await ModelService.ConfigureProfile(selectedProfile.id, "", key, "");
    setProfiles(updated ?? []);
    setApiKeyInput("");
  };

  const send = async () => {
    if (!prompt.trim() || running) return;
    setRunning(true);
    setItems((prev) => [...prev, { type: "user", text: prompt }]);
    cancel.current = await runTurn(
      harness,
      profileId,
      prompt,
      (e) => setItems((prev) => reduce(prev, e)),
      () => {
        setRunning(false);
        cancel.current = null;
      },
    );
  };

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-sm" data-testid="ai-transcript">
        {items.map((it, i) => {
          switch (it.type) {
            case "user":
              return (
                <div key={i} className="ml-auto max-w-[80%] rounded-lg bg-secondary px-3 py-2 select-text">
                  {it.text}
                </div>
              );
            case "session":
              return (
                <div key={i} className="text-xs text-muted-foreground">
                  {it.harness} · {it.model || "default model"} · Navis MCP{" "}
                  <span className={it.mcp === "connected" ? "text-emerald-400" : "text-destructive"}>{it.mcp}</span>
                </div>
              );
            case "text":
              return (
                <div key={i} className="whitespace-pre-wrap select-text">
                  {it.text}
                </div>
              );
            case "thinking":
              return (
                <div key={i} className="whitespace-pre-wrap text-xs text-muted-foreground italic select-text">
                  {it.text}
                </div>
              );
            case "tool":
              return <ToolCard key={i} item={it} />;
            case "done":
              return (
                <div key={i} className="text-xs text-muted-foreground">
                  {it.isError ? "失败" : "完成"}
                  {it.durationMs ? ` · ${(it.durationMs / 1000).toFixed(1)} s` : ""}
                  {it.costUsd ? ` · $${it.costUsd.toFixed(4)}` : ""}
                </div>
              );
            case "error":
              return (
                <div key={i} className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive select-text">
                  {it.text}
                </div>
              );
          }
        })}
      </div>
      {harness === "claude" && selectedProfile && !selectedProfile.hasApiKey && (
        <div className="flex shrink-0 items-center gap-2 border-t bg-muted/20 px-3 py-2 text-xs">
          <KeyRound className="size-3.5 text-muted-foreground" />
          <span className="text-muted-foreground">{selectedProfile.name} API Key（仅存内存，路由至 {selectedProfile.baseUrl}）：</span>
          <input
            type="password"
            value={apiKeyInput}
            onChange={(e) => setApiKeyInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && saveKey()}
            placeholder="sk-..."
            className="h-7 flex-1 rounded border bg-background px-2 text-xs outline-none select-text focus:ring-1 focus:ring-ring"
          />
          <Button size="sm" variant="secondary" className="h-7 px-2.5 text-xs" onClick={saveKey} disabled={!apiKeyInput.trim()}>
            保存 Key
          </Button>
        </div>
      )}
      <div className="flex shrink-0 items-end gap-2 border-t p-3">
        <div className="flex flex-col gap-1.5">
          <select
            value={harness}
            onChange={(e) => onHarnessChange(e.target.value)}
            className="h-8 rounded-md border bg-background px-2 text-xs"
            disabled={running}
          >
            {HARNESSES.map((h) => (
              <option key={h.id} value={h.id}>
                {h.label}
              </option>
            ))}
          </select>
          <select
            value={profileId}
            onChange={(e) => setProfileId(e.target.value)}
            className="h-8 rounded-md border bg-background px-2 text-xs"
            disabled={running || harness === "codex"}
            title={harness === "codex" ? "Phase 0 暂仅支持 Claude Code 走 llmproxy 路由" : "选择模型 Profile"}
          >
            <option value="">默认（本机环境）</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.hasApiKey ? "" : "（未配置 Key）"}
              </option>
            ))}
          </select>
        </div>
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && send()}
          rows={2}
          className="min-h-8 flex-1 resize-none rounded-md border bg-background px-3 py-1.5 text-sm outline-none select-text focus:ring-1 focus:ring-ring"
          placeholder="让 AI 通过 Navis MCP 排查…（Ctrl+Enter 发送）"
        />
        {running ? (
          <Button size="sm" variant="secondary" onClick={() => cancel.current?.()}>
            <CircleStop /> 中断
          </Button>
        ) : (
          <Button size="sm" onClick={send} data-testid="ai-send">
            <Send /> 发送
          </Button>
        )}
      </div>
    </div>
  );
}

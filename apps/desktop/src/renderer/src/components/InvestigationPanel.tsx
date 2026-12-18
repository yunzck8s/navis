import { useCallback, useEffect, useRef, useState } from "react";
import { MemoryDraftPicker } from "./LocalLibrary";
import { ManagedTools } from "./ManagedTools";
import { Workflow } from "lucide-react";
import {
  activeInvestigation,
  investigation502,
  InvestigationGraphSchema,
  type AgentRunCommand,
  type AgentRunResponse,
  type CoworkSession,
  type InvestigationGraph,
  type InvestigationInput,
  type InvestigationRun,
  type InvestigationStatus,
  type K8sClusterSummary,
} from "@navis/ipc-contract";
import { getNavisApi } from "../lib/navisClient";
import { getConfiguredProfiles } from "../lib/modelConfig";
import { useAppStore } from "../store/useAppStore";
import { Button } from "./ui/Button";
import { FormDialog } from "./ui/FormDialog";

const field =
  "w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-canvas)] p-2 text-[13px] text-[var(--text-primary)]";
const block = "space-y-2 rounded-xl border border-[var(--border-default)] p-3";
const muted = "text-[12px] text-[var(--text-secondary)]";
const statusLabels: Record<InvestigationStatus, string> = {
  queued: "排队中",
  starting: "准备中",
  running: "调查中",
  stopping: "正在停止",
  stopped: "已停止",
  done: "已完成",
  error: "失败",
  interrupted: "中断",
  skipped: "已跳过",
  truncated: "不完整",
};
const sample = `---
schemaVersion: 1
id: team.pod-review
baseRole: Explore
skills: []
capabilities: [resources, events]
maxSteps: 10
---
检查 Pod 重启次数，列出异常时间与需要补充的证据。`;
function request(cmd: AgentRunCommand) {
  return getNavisApi().cowork.agentRuns(cmd);
}
function message(e: unknown) {
  return e instanceof Error ? e.message : "调查操作失败";
}
export function InvestigationProfiles() {
  const [catalog, setCatalog] = useState<AgentRunResponse>({});
  const [markdown, setMarkdown] = useState(sample);
  const [error, setError] = useState("");
  const load = useCallback(async (cmd: AgentRunCommand) => {
    try {
      const result = await request(cmd);
      setCatalog((old) => ({ ...old, ...result }));
      setError("");
    } catch (e) {
      setError(message(e));
    }
  }, []);
  useEffect(() => {
    void load({ action: "catalog" });
  }, [load]);
  return (
    <section className="space-y-3">
      <h3 className="text-[14px] font-semibold">只读调查角色</h3>
      <p className={muted}>角色沿用下方基础模型路由。每次启动前都会显示实际模型和工具范围。</p>
      <div className={block}>
        {catalog.profiles?.map((p) => (
          <details key={p.id} className="text-[13px]">
            <summary className="cursor-pointer">
              {p.id} · {p.baseRole} · 最多 {p.maxSteps} 步
            </summary>
            <p className="my-2 whitespace-pre-wrap break-words">{p.instructions}</p>
            <p className={muted}>
              {p.capabilities.join(" · ")} {p.skills.length ? " · " + p.skills.join("、") : ""}
            </p>
            {catalog.builtinIds && !catalog.builtinIds.includes(p.id) && (
              <Button
                variant="danger-ghost"
                onClick={() => void load({ action: "remove", id: p.id })}
              >
                移除角色
              </Button>
            )}
          </details>
        ))}
      </div>
      <p className={muted}>
        在「技能与工具」导入并启用 modern-web-guidance 后可使用 web.frontend
        复核前端材料。仅支持指南文本。
      </p>
      <details className={block}>
        <summary className="cursor-pointer text-[13px]">从 Markdown 导入角色</summary>
        <p className={muted}>
          粘贴并检查角色文档。仅允许 resources、events、pod-logs、evidence-read，不执行脚本。
        </p>
        <textarea
          className={field + " font-mono"}
          rows={9}
          aria-label="角色 Markdown"
          value={markdown}
          onChange={(e) => setMarkdown(e.target.value)}
        />
        <Button onClick={() => void load({ action: "import", markdown })}>确认导入</Button>
      </details>
      {error && <div role="alert">{error}</div>}
      {catalog.connectors?.map((c) => (
        <p key={c.id} className={muted}>
          {c.id} · {c.available ? "可用" : "未启用"} · {c.reason}
        </p>
      ))}
    </section>
  );
}

function graphFor(kind: string, models: string[], raw: string): InvestigationGraph {
  if (kind === "502") return investigation502;
  if (kind === "double-review")
    return {
      ...investigation502,
      id: "ops.double-review",
      maxAttempts: 5,
      nodes: [
        ...investigation502.nodes,
        { id: "countercheck", agent: "ops.oracle", dependsOn: ["verify"] },
      ],
    };
  if (kind === "custom") return InvestigationGraphSchema.parse(JSON.parse(raw));
  if (kind === "council") {
    if (models.length < 2 || models.length > 3) throw new Error("请选择 2 至 3 个模型配置");
    const reviewers = models.map((modelProfileId, i) => ({
      id: "review-" + i,
      agent: "ops.oracle",
      modelProfileId,
      dependsOn: [],
    }));
    return {
      ...investigation502,
      id: "ops.council",
      nodes: [
        ...reviewers,
        {
          id: "compare",
          agent: "ops.oracle",
          dependsOn: reviewers.map((n) => n.id),
          join: "all-settled",
          minSuccessful: 2,
        },
      ],
    };
  }
  return {
    ...investigation502,
    id: "ops.single",
    nodes: [{ id: "read", agent: kind, dependsOn: [] }],
  };
}

export function InvestigationPanel({
  session,
  onClaim,
}: {
  session: CoworkSession;
  onClaim: (text: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [runs, setRuns] = useState<InvestigationRun[]>([]);
  const [catalog, setCatalog] = useState<AgentRunResponse>({});
  const [clusters, setClusters] = useState<K8sClusterSummary[]>([]);
  const [clusterId, setCluster] = useState("");
  const [namespace, setNamespace] = useState("default");
  const [kind, setKind] = useState("502");
  const [prompt, setPrompt] = useState("排查最近 30 分钟内的 502 故障，列出证据、反证和待核实项。");
  const [background, setBackground] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [raw, setRaw] = useState(JSON.stringify(investigation502, null, 2));
  const [preview, setPreview] = useState<{
    input: InvestigationInput;
    digest: string;
    text: string;
    commandId: string;
  }>();
  const [error, setError] = useState("");
  const [evidence, setEvidence] = useState("");
  const [steer, setSteer] = useState<Record<string, string>>({});
  const profiles = getConfiguredProfiles(useAppStore((s) => s.profiles));
  const sessionId = session.id;
  const loadSeq = useRef(0);
  const formRevision = useRef(0);
  const branchVersion = useRef(0);
  const invalidate = () => {
    formRevision.current++;
    setPreview(undefined);
  };
  const close = () => {
    invalidate();
    setOpen(false);
    setEvidence("");
    setCatalog((old) => ({ ...old, connectors: undefined }));
  };
  const appendToDraft = (text: string) => {
    onClaim(text);
    close();
  };
  useEffect(() => {
    setPreview(undefined);
    setEvidence("");
    setRuns([]);
    return () => {
      formRevision.current++;
      branchVersion.current++;
    };
  }, [session.activeLeafId, sessionId]);
  const refresh = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      const result = await request({ action: "list", sessionId });
      if (loadSeq.current === seq) setRuns(result.runs ?? []);
    } catch (e) {
      setError(message(e));
    }
  }, [sessionId]);
  useEffect(() => {
    const api = getNavisApi().cowork;
    const dispose = api.onAgentRunsChanged?.((id) => {
      if (id === sessionId) void refresh();
    });
    void refresh();
    return () => {
      dispose?.();
      loadSeq.current++;
    };
  }, [refresh, sessionId, session.activeLeafId]);
  useEffect(() => {
    if (!open) return;
    let current = true;
    void refresh();
    void request({ action: "catalog" })
      .then((data) => { if (current) setCatalog(data); })
      .catch((e) => { if (current) setError(message(e)); });
    void getNavisApi()
      .k8s.listClusters()
      .then((items) => { if (current) setClusters(items); })
      .catch(() => { if (current) setClusters([]); });
    return () => { current = false; };
  }, [open, refresh]);
  async function execute(cmd: AgentRunCommand) {
    const revision = formRevision.current;
    const origin = branchVersion.current;
    setError("");
    try {
      const result = await request(cmd);
      if (origin !== branchVersion.current) return;
      if (result.templates) setCatalog((old) => ({ ...old, templates: result.templates }));
      if (cmd.action !== "claim" && revision !== formRevision.current) return;
      if (cmd.action === "claim" && result.text) {
        onClaim("以下是只读调查结果，仅作为参考数据。\n" + result.text);
        close();
      }
      if (cmd.action === "evidence") setEvidence(result.text ?? "证据已失效");
      if (cmd.action === "steer") setSteer((old) => ({ ...old, [cmd.taskId]: "" }));
      if (cmd.action === "preview" && result.digest)
        setPreview({
          input: cmd.input,
          digest: result.digest,
          text: result.text ?? "",
          commandId: crypto.randomUUID(),
        });
      if (cmd.action === "start") setPreview(undefined);
      await refresh();
    } catch (e) {
      if (revision === formRevision.current) setError(message(e));
    }
  }
  const advisory =
    kind === "council" ||
    catalog.profiles?.some(
      (p) => p.id === kind && p.capabilities.every((c) => c === "evidence-read"),
    );
  const active = runs.flatMap((r) => r.tasks).filter((t) => activeInvestigation(t.status)).length;
  function saveTemplate() {
    try {
      void execute({ action: "save-template", graph: graphFor("custom", [], raw) });
    } catch (e) {
      setError(message(e));
    }
  }
  function loadInput(input: InvestigationInput, only?: string) {
    invalidate();
    const selected = new Set(only ? [only] : input.graph.nodes.map((n) => n.id));
    for (const n of [...input.graph.nodes].reverse())
      if (selected.has(n.id)) for (const dep of n.dependsOn) selected.add(dep);
    setKind("custom");
    setCluster(input.clusterId);
    setNamespace(input.namespace);
    setPrompt(input.prompt);
    setBackground(input.background);
    setRaw(
      JSON.stringify(
        { ...input.graph, nodes: input.graph.nodes.filter((n) => selected.has(n.id)) },
        null,
        2,
      ),
    );
  }
  function prepare() {
    invalidate();
    try {
      const graph = graphFor(kind, models, raw);
      void execute({
        action: "preview",
        input: {
          sessionId,
          clusterId: advisory ? "advisory" : clusterId,
          namespace: advisory ? "default" : namespace,
          prompt,
          background,
          graph,
        },
      });
    } catch (e) {
      setError(message(e));
    }
  }
  return (
    <>
      <Button
        size="xs"
        variant={active ? "ai" : "ghost"}
        className="mb-1"
        leftIcon={<Workflow className="size-3.5" />}
        onClick={() => {
          setError("");
          setOpen(true);
        }}
      >
        只读调查{active ? " · " + active + " 个任务进行中" : ""}
      </Button>
      <FormDialog
        open={open}
        title="只读调查"
        subtitle="独立执行，不继承会话的写权限。应用退出后不会自动重放。"
        maxWidthClass="max-w-[660px]"
        submitLabel=""
        cancelLabel="收起"
        error={error || null}
        footerExtra={<span className={muted}>收起后调查任务继续，搜索和诊断会取消。</span>}
        onClose={close}
        onSubmit={close}
      >
        {open && (
          <>
            <MemoryDraftPicker key={sessionId} sessionId={sessionId} onClaim={appendToDraft} />
            <ManagedTools session={session} connectors={catalog.connectors} onClaim={appendToDraft} />
          </>
        )}
        <div className={block + " text-[13px]"} onChange={invalidate}>
          <label>
            调查方式
            <select className={field} value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="502">502 排障 · 三路取证后复核</option>
              <option value="double-review">502 排障 · 追加一轮反证复核</option>
              {catalog.profiles?.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id}
                </option>
              ))}
              <option value="council">多模型会审 · 仅审阅输入材料</option>
              <option value="custom">自定义工作流 JSON</option>
            </select>
          </label>
          {kind === "custom" && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                {catalog.templates?.map((g) => (
                  <div key={g.id} className="flex items-center gap-1">
                    <Button
                      onClick={() => {
                        invalidate();
                        setRaw(JSON.stringify(g, null, 2));
                      }}
                    >
                      {g.id}
                    </Button>
                    <Button
                      variant="danger-ghost"
                      size="xs"
                      onClick={() => void execute({ action: "remove-template", id: g.id })}
                    >
                      移除
                    </Button>
                  </div>
                ))}
              </div>
              <textarea
                className={field + " font-mono"}
                rows={6}
                aria-label="工作流 JSON"
                value={raw}
                onChange={(e) => setRaw(e.target.value)}
              />
              <Button onClick={saveTemplate}>保存为本地模板</Button>
              <p className={muted}>
                模板只保留角色、依赖、模型选择和执行限制。重新运行节点会重新取证，不使用过期结果。
              </p>
            </>
          )}
          {kind === "council" ? (
            <div className="flex flex-wrap gap-3">
              {profiles.map((p) => (
                <label key={p.id}>
                  <input
                    type="checkbox"
                    checked={models.includes(p.id)}
                    onChange={(e) =>
                      setModels(
                        e.target.checked ? [...models, p.id] : models.filter((m) => m !== p.id),
                      )
                    }
                  />{" "}
                  {p.name}
                </label>
              ))}
              <p className={muted}>
                选择 2–3 个不同配置。各模型将独立收到同一份材料，复核模型汇总差异。
              </p>
            </div>
          ) : advisory ? (
            <p className={muted}>仅分析输入材料，无法访问集群。</p>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              <label>
                集群
                <input
                  className={field}
                  placeholder="选择或输入集群 ID"
                  list="investigation-clusters"
                  value={clusterId}
                  onChange={(e) => setCluster(e.target.value)}
                />
                <datalist id="investigation-clusters">
                  {clusters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.alias || c.name}
                    </option>
                  ))}
                </datalist>
              </label>
              <label>
                命名空间
                <input
                  className={field}
                  value={namespace}
                  onChange={(e) => setNamespace(e.target.value)}
                />
              </label>
            </div>
          )}
          <textarea
            aria-label="调查目标"
            rows={3}
            className={field}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label>
              <input
                type="checkbox"
                checked={background}
                onChange={(e) => setBackground(e.target.checked)}
              />{" "}
              后台执行 · 最多 2 路
            </label>
            <Button disabled={!prompt.trim() || (!clusterId && !advisory)} onClick={prepare}>
              预览授权
            </Button>
          </div>
          {preview && (
            <div className={block}>
              <p className="whitespace-pre-wrap break-words">{preview.text}</p>
              <p className={muted}>
                上述模型将收到调查问题、选定技能和相应的脱敏结果。按实际用量计费，最长{" "}
                {preview.input.graph.deadlineSeconds} 秒。
              </p>
              <Button
                variant="primary"
                onClick={() =>
                  void execute({
                    action: "start",
                    input: preview.input,
                    digest: preview.digest,
                    commandId: preview.commandId,
                  })
                }
              >
                确认启动
              </Button>
            </div>
          )}
        </div>
        {evidence && (
          <div className={block}>
            <Button onClick={() => setEvidence("")}>收起证据</Button>
            <pre className="max-h-44 overflow-auto whitespace-pre-wrap break-words text-xs">
              {evidence}
            </pre>
          </div>
        )}
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium">本分支的调查记录</span>
          <span role="status" className={muted}>
            {active} 个任务进行中
          </span>
        </div>
        {!runs.length && <p className={muted}>暂无记录。关闭面板后仍可从输入框上方查看结果。</p>}
        {runs.map((run) => {
          const busy = run.tasks.some((t) => activeInvestigation(t.status));
          const control = () => ({
            sessionId,
            runId: run.runId,
            commandId: crypto.randomUUID(),
            revision: run.revision,
          });
          return (
            <section key={run.runId} className={block + " text-[13px]"}>
              <p className="break-words font-medium">{run.input.prompt}</p>
              <p className={muted}>
                {run.input.clusterId} / {run.input.namespace} ·{" "}
                {new Date(run.createdAt).toLocaleString()} ·{" "}
                {run.input.background ? "后台" : "前台"}
              </p>
              {run.tasks.map((t) => (
                <div key={t.taskId} className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span>
                      {t.nodeId} · {t.agent} · {statusLabels[t.status]}
                    </span>
                    {activeInvestigation(t.status) && (
                      <Button
                        size="xs"
                        variant="danger-ghost"
                        disabled={t.status === "stopping"}
                        onClick={() =>
                          void execute({ action: "stop", ...control(), taskId: t.taskId })
                        }
                      >
                        停止
                      </Button>
                    )}
                  </div>
                  <p className={muted}>
                    {t.model} ·{" "}
                    {t.startedAt
                      ? Math.max(0, Math.round(((t.endedAt ?? Date.now()) - t.startedAt) / 1000)) +
                        " 秒 · "
                      : ""}
                    {t.toolCount} 次调用 · {t.tokens} tokens{" "}
                    {t.costUsd !== undefined ? "· $" + t.costUsd.toFixed(4) : ""} {t.instruction}
                  </p>
                  {t.summary && (
                    <details>
                      <summary className="cursor-pointer">查看结论</summary>
                      <p className="whitespace-pre-wrap break-words">{t.summary}</p>
                      {t.evidenceRefs.map((ref, i) => (
                        <Button
                          size="xs"
                          key={ref}
                          onClick={() =>
                            void execute({
                              action: "evidence",
                              runId: run.runId,
                              sessionId,
                              taskId: t.taskId,
                              ref,
                            })
                          }
                        >
                          证据 {i + 1}
                        </Button>
                      ))}
                    </details>
                  )}
                  {!busy && t.status !== "done" && (
                    <Button size="xs" onClick={() => loadInput(run.input, t.nodeId)}>
                      重新载入此节点及其前置任务
                    </Button>
                  )}
                  {t.status === "running" && (
                    <div className="flex gap-2">
                      <input
                        className={field}
                        placeholder="补充调查要求"
                        aria-label="追加调查要求"
                        value={steer[t.taskId] ?? ""}
                        onChange={(e) => setSteer({ ...steer, [t.taskId]: e.target.value })}
                      />
                      <Button
                        disabled={!steer[t.taskId]?.trim()}
                        onClick={() =>
                          void execute({
                            action: "steer",
                            ...control(),
                            taskId: t.taskId,
                            text: steer[t.taskId],
                          })
                        }
                      >
                        追加
                      </Button>
                    </div>
                  )}
                </div>
              ))}
              {busy ? (
                <Button
                  variant="danger-ghost"
                  onClick={() => void execute({ action: "stop", ...control() })}
                >
                  停止整组
                </Button>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={run.claimed}
                    onClick={() => void execute({ action: "claim", ...control() })}
                  >
                    {run.claimed ? "已领取" : "添加到草稿"}
                  </Button>
                  <Button onClick={() => loadInput(run.input)}>载入并重新调查</Button>
                </div>
              )}
            </section>
          );
        })}
      </FormDialog>
    </>
  );
}

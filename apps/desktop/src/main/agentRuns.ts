import { randomUUID } from "node:crypto";
import { estimateTextTokens } from "../shared/estimateTextTokens.js";
import { ManagedCommands } from "./managedCommands.js";
import { managedMcpReadiness } from "./managedMcp.js";
import {
  activeInvestigation,
  type AgentRunCommand,
  type AgentRunResponse,
  type CoworkSession,
  type InvestigationInput,
  type InvestigationRun,
  type InvestigationTask,
  type ModelProfile,
  type AgentModelConfig,
} from "@navis/ipc-contract";
import type {
  InvestigationReply,
  InvestigationRequest,
  LeasedModelEndpoint,
} from "../workers/workerMessages.js";
import { resolveSubagentRoute, isModelProfileConfigured } from "./modelPresets.js";
import { builtins, digest, parseProfile, RunFiles, safeMaterial } from "./agentProfiles.js";
import { investigationTools } from "../shared/investigationTools.js";

interface Dependencies {
  changed?: (sessionId: string) => void;
  session(id: string): CoworkSession | null;
  profiles(): Promise<ModelProfile[]>;
  routing(): AgentModelConfig;
  skill(id: string, prompt?: string): { digest: string; text: string } | null;
  send(msg: InvestigationRequest): void;
  issue(
    run: InvestigationRun,
    task: InvestigationTask,
    tools: string[],
  ): Promise<{ endpoint: LeasedModelEndpoint; mcpEndpoint?: { url: string; token: string } }>;
  revoke(scope: string): Promise<{ ok: boolean }>;
}

type Task = InvestigationTask;
type Run = InvestigationRun;
type Plan = Awaited<ReturnType<AgentRuns["plan"]>>;
type Execution = {
  run: Run;
  task: Task;
  timer: NodeJS.Timeout;
  issuing?: Promise<void>;
  finishing?: boolean;
};
const live = (task: Task) => activeInvestigation(task.status);
const inFlight = (t: Task) => live(t) && t.status !== "queued";
const planKey = (r: Run) => r.input.sessionId + "\n" + r.runId;
const scopeOf = (run: Run, task: Task) => run.input.sessionId + ":" + task.attemptId;

export function readyNodes(run: Run) {
  const ready: Task[] = [];
  for (const task of run.tasks) {
    if (task.status !== "queued") continue;
    const node = run.input.graph.nodes.find((n) => n.id === task.nodeId);
    if (!node) throw new Error("工作流缺少节点");
    const deps = run.tasks.filter((t) => node.dependsOn.includes(t.nodeId));
    if (deps.some(live)) continue;
    const required =
      node.join === "all-settled" ? (node.minSuccessful ?? 1) : node.dependsOn.length;
    if (deps.filter((t) => t.status === "done").length < required) {
      task.status = "skipped";
      task.summary = "前置任务未达到完整成功数量";
      task.endedAt = Date.now();
    } else ready.push(task);
  }
  return ready;
}

export class AgentRuns {
  readonly managed = new ManagedCommands(id=>this.session(id));
  private files: RunFiles;
  private readonly branches = new Map<
    string,
    { leaf: string | null; ancestors: Set<string | null> }
  >();
  private readonly history = new Map<string, Run[]>();
  private readonly plans = new Map<string, Plan>();
  private readonly running = new Map<string, Execution>();
  private readonly receipts = new Map<string, string>();
  private readonly previews = new Map<string, (text?: string) => void>();
  private readonly closing = new Set<string>();
  private readonly failed = new Set<string>();
  constructor(
    dir: string,
    private readonly deps: Dependencies,
  ) {
    this.files = new RunFiles(dir);
  }

  private session(id: string) {
    const s = this.deps.session(id);
    if (!s || s.readOnlySession || this.closing.has(id)) throw new Error("当前会话不可派发调查");
    return s;
  }
  private runs(id: string) {
    let runs = this.history.get(id);
    if (!runs) {
      runs = this.files.read(id);
      for (const run of runs) {
        if (!run.tasks.some(live)) continue;
        for (const t of run.tasks)
          if (live(t)) {
            t.status = "interrupted";
            t.summary = "上次进程中断，未自动重放";
            t.endedAt = Date.now();
          }
        this.persist(run);
      }
      this.history.set(id, runs);
    }
    return runs;
  }

  private visible(id: string, origin: string | null) {
    const active = this.session(id).activeLeafId ?? null;
    const branch = this.branches.get(id);
    return origin === active || (active === branch?.leaf && branch.ancestors.has(origin));
  }
  branchChanged(
    id: string,
    leaf: string | null,
    nodes: readonly { id: string; parentId: string | null }[] = [],
  ) {
    this.managed.revoke(id, leaf);
    const parents = new Map(nodes.map((n) => [n.id, n.parentId]));
    const ancestors = new Set<string | null>();
    let cursor = leaf;
    while (cursor !== null && !ancestors.has(cursor)) {
      ancestors.add(cursor);
      if (!parents.has(cursor)) break;
      cursor = parents.get(cursor) ?? null;
    }
    if (cursor === null) ancestors.add(null);
    this.branches.set(id, { leaf, ancestors });
    for (const run of this.history.get(id) ?? []) {
      if (ancestors.has(run.originLeafId)) continue;
      if (run.tasks.some(live)) {
        for (const task of run.tasks) this.stop(task);
        this.persist(run);
      }
      try {
        this.deps.send({ type: "investigation_clear", sessionId: id, runId: run.runId });
      } catch {
        /* A terminated Worker holds no evidence. */
      }
    }
    this.pump(id);
    this.deps.changed?.(id);
  }

  private catalog() {
    return {
      profiles: this.files
        .profiles()
        .filter((p) => p.id !== "web.frontend" || this.deps.skill("modern-web-guidance")),
      builtinIds: builtins.map((p) => p.id),
    };
  }

  async plan(input: InvestigationInput, origin?: string | null) {
    const session = this.session(input.sessionId);
    safeMaterial(input.prompt);
    const leaf = origin === undefined ? (session.activeLeafId ?? null) : origin;
    const models = await this.deps.profiles();
    const profiles = this.files.profiles();
    const nodes = input.graph.nodes.map((n) => {
      const profile = profiles.find((p) => p.id === n.agent);
      if (!profile) throw new Error("角色不存在，请重新选择");
      const skills = profile.skills.map((id) => {
        if (id === "modern-web-guidance" && profile.id !== "web.frontend")
          throw new Error("Web 指南仅授权给 web.frontend 角色");
        const skill = this.deps.skill(id, input.prompt);
        if (!skill) throw new Error("技能缺失或已禁用：" + id);
        return { ...skill, text: safeMaterial(skill.text.slice(0, 8192)) };
      });
      const route = resolveSubagentRoute(
        session.profileId,
        session.model,
        this.deps.routing(),
        profile.baseRole,
      );
      const profileId = n.modelProfileId ?? route.profileId;
      const target = models.find((m) => m.id === profileId && isModelProfileConfigured(m));
      if (!target) throw new Error("请先配置可用的调查模型");
      return {
        profile,
        skills,
        profileId,
        model: (!n.modelProfileId && route.modelOverride) || target.model,
        routeDigest: digest(target),
        provider: target.provider,
      };
    });
    if (
      this.session(input.sessionId) !== session ||
      !this.visible(input.sessionId, leaf) ||
      (origin === undefined && (session.activeLeafId ?? null) !== leaf)
    )
      throw new Error("来源分支已变化");
    const fingerprint = digest({ input, leaf, nodes, mode: session.executionMode });
    return { nodes, digest: fingerprint, leaf };
  }

  private persist(run: Run) {
    run.revision++;
    try {
      this.files.write(run);
    } catch {
      this.failed.add(run.input.sessionId);
      for (const task of run.tasks)
        if (live(task)) {
          task.status = "interrupted";
          task.summary = "任务记录写入失败，已停止派发";
          this.abandon(task);
        }
      throw new Error("任务记录写入失败，请检查存储空间");
    }
    this.deps.changed?.(run.input.sessionId);
  }
  private abandon(task: Task) {
    const entry = this.running.get(task.attemptId);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.running.delete(task.attemptId);
    try {
      this.deps.send({ type: "investigation_stop", attemptId: task.attemptId });
    } catch {
      /* Worker already exited. */
    }
    void this.revoke(entry);
  }

  async command(cmd: AgentRunCommand): Promise<AgentRunResponse> {
    if (cmd.action === "catalog")
      return {
        ...this.catalog(),
        templates: this.files.templates(),
        connectors: managedMcpReadiness(),
      };
    if (cmd.action === "save-template" || cmd.action === "remove-template") {
      this.files.updateTemplate(cmd.action === "save-template" ? cmd.graph : cmd.id);
      return { templates: this.files.templates() };
    }
    if (cmd.action === "import" || cmd.action === "remove") {
      if (cmd.action === "remove") {
        if (
          [...this.history.values()]
            .flat()
            .some((r) => r.tasks.some((t) => t.agent === cmd.id && live(t)))
        )
          throw new Error("请先停止使用该角色的调查");
        this.files.update(cmd.id);
      } else this.files.update(parseProfile(cmd.markdown));
      return this.catalog();
    }
    if (cmd.action === "preview" || cmd.action === "start") {
      const { input } = cmd;
      const plan = await this.plan(input);
      if (cmd.action === "preview") {
        const estimate = plan.nodes.reduce(
          (sum, n) =>
            sum +
            estimateTextTokens(
              [input.prompt, n.profile.instructions, ...n.skills.map((s) => s.text)].join("\n"),
            ),
          0,
        );
        return {
          digest: plan.digest,
          text:
            input.clusterId +
            " / " +
            input.namespace +
            " · " +
            input.prompt +
            "\n" +
            plan.nodes
              .map(
                ({ profile, provider, model }) =>
                  profile.id +
                  " → " +
                  provider +
                  " / " +
                  model +
                  " · " +
                  profile.maxSteps +
                  " 步 · " +
                  profile.capabilities.join("、") +
                  (profile.skills.length ? " · 技能 " + profile.skills.join("、") : ""),
              )
              .join("\n") +
            "\n首轮问题、角色和技能约 " +
            estimate +
            " tokens，另计系统提示、工具、交接及回复。",
        };
      }
      if (plan.digest !== cmd.digest) throw new Error("授权、分支或配置发生变化，请重新预览");
      const runs = this.runs(input.sessionId);
      const duplicate = runs.find((r) => r.runId === cmd.commandId);
      if (duplicate) {
        if (duplicate.digest !== cmd.digest) throw new Error("任务 ID 已用于其他请求");
        return { runId: cmd.commandId };
      }
      if (this.failed.has(input.sessionId)) throw new Error("存储异常，暂停派发");
      if (
        runs.some(
          (r) => r.deadline + 5000 > Date.now() && r.tasks.some((t) => t.status === "interrupted"),
        )
      )
        throw new Error("上次任务仍在租约隔离期，请稍后再试");
      if (runs.flatMap((r) => r.tasks.filter(live)).length + plan.nodes.length > 16)
        throw new Error("当前会话待执行任务已达上限");
      const createdAt = Date.now();
      const run: Run = {
        schemaVersion: 1,
        runId: cmd.commandId,
        revision: 0,
        input,
        createdAt,
        originLeafId: plan.leaf,
        digest: plan.digest,
        deadline: createdAt + input.graph.deadlineSeconds * 1000,
        tasks: plan.nodes.map(({ profile, profileId, model }, i) => ({
          taskId: randomUUID(),
          attemptId: randomUUID(),
          nodeId: input.graph.nodes[i].id,
          agent: profile.id,
          model,
          profileId,
          seq: 0,
          status: "queued",
          toolCount: 0,
          tokens: 0,
          summary: "",
          evidenceRefs: [],
        })),
      };
      this.persist(run);
      runs.unshift(run);
      this.plans.set(planKey(run), plan);
      this.pump(input.sessionId);
      return { runId: run.runId };
    }
    const session = this.session(cmd.sessionId);
    const runs = this.runs(cmd.sessionId);
    const leaf = session.activeLeafId ?? null;
    if (cmd.action === "list")
      return { runs: runs.filter((r) => this.visible(cmd.sessionId, r.originLeafId)).slice(0, 50) };
    const run = runs.find(
      (r) => r.runId === cmd.runId && this.visible(cmd.sessionId, r.originLeafId),
    );
    if (!run) throw new Error("任务不存在或不属于当前分支");
    if (cmd.action === "evidence") {
      const task = run.tasks.find(
        (t) => t.taskId === cmd.taskId && t.evidenceRefs.includes(cmd.ref),
      );
      if (!task || task.status !== "done") throw new Error("无权读取此证据");
      const requestId = randomUUID();
      const text = await new Promise<string | undefined>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.previews.delete(requestId);
          resolve(undefined);
        }, 3000);
        this.previews.set(requestId, (value) => {
          clearTimeout(timer);
          resolve(value);
        });
        try {
          this.deps.send({
            type: "investigation_preview",
            requestId,
            ref: cmd.ref,
            attemptId: task.attemptId,
          });
        } catch (err) {
          this.previews.delete(requestId);
          clearTimeout(timer);
          reject(err);
        }
      });
      if (!text || (this.session(cmd.sessionId).activeLeafId ?? null) !== leaf)
        throw new Error("证据已失效，请重新取证");
      return { text };
    }
    const receipt = digest(cmd);
    if (this.receipts.has(cmd.commandId)) {
      if (this.receipts.get(cmd.commandId) !== receipt) throw new Error("重复命令冲突");
      return {};
    }
    if (cmd.revision !== run.revision && cmd.action !== "stop")
      throw new Error("进度已更新，请刷新");
    let text: string | undefined;
    if (cmd.action === "claim") {
      if (run.claimed || run.tasks.some(live)) throw new Error("结果已领取或尚未完成");
      text = run.tasks
        .map((t) => t.agent + " (" + t.status + ")\n" + t.summary)
        .join("\n")
        .slice(0, 12000);
      run.claimed = true;
    } else if (cmd.action === "steer") {
      const task = run.tasks.find((t) => t.taskId === cmd.taskId && t.status === "running");
      if (!task) throw new Error("当前任务不可追加");
      this.deps.send({
        type: "investigation_steer",
        attemptId: task.attemptId,
        text: safeMaterial(cmd.text).replaceAll(run.input.clusterId, "authorized-cluster"),
      });
      task.instruction = "已提交";
    } else {
      const selected = run.tasks.filter((t) => !cmd.taskId || t.taskId === cmd.taskId);
      if (!selected.length) throw new Error("任务不存在");
      for (const t of selected) this.stop(t);
    }
    this.persist(run);
    this.receipts.set(cmd.commandId, receipt);
    if (this.receipts.size > 512) this.receipts.delete(this.receipts.keys().next().value ?? "");
    this.pump(cmd.sessionId);
    return { text };
  }

  private pump(id: string) {
    if (this.closing.has(id) || this.failed.has(id)) return;
    const all = this.history.get(id) ?? [];
    let active = all.flatMap((r) => r.tasks.filter(inFlight)).length;
    let bg = all.filter((r) => r.input.background).flatMap((r) => r.tasks.filter(inFlight)).length;
    for (const run of [...all]
      .reverse()
      .sort((a, b) => Number(a.input.background) - Number(b.input.background))) {
      const plan = this.plans.get(planKey(run));
      if (!plan) continue;
      const { input } = run;
      const queued = run.tasks.filter((t) => t.status === "queued").length;
      if (Date.now() >= run.deadline)
        for (const t of run.tasks)
          if (t.status === "queued") {
            t.status = "skipped";
            t.summary = "超过工作流时限";
            t.endedAt = Date.now();
          }
      const ready = readyNodes(run);
      if (queued !== run.tasks.filter((t) => t.status === "queued").length) this.persist(run);
      for (const task of ready) {
        if (
          active >= 4 ||
          (input.background && bg >= 2) ||
          run.tasks.filter(inFlight).length >= input.graph.maxParallel
        )
          break;
        task.status = "starting";
        task.startedAt = Date.now();
        this.persist(run);
        const timer = setTimeout(() => this.stop(task), Math.max(1, run.deadline - Date.now()));
        const entry = { run, task, timer };
        this.running.set(task.attemptId, entry);
        const i = run.tasks.indexOf(task);
        const parents = run.tasks.filter((t) => input.graph.nodes[i].dependsOn.includes(t.nodeId));
        const { profile, skills } = plan.nodes[i];
        const refs = parents.filter((t) => t.status === "done").flatMap((t) => t.evidenceRefs);
        try {
          this.deps.send({
            type: "investigate",
            sessionId: id,
            attemptId: task.attemptId,
            runId: run.runId,
            leafId: plan.leaf ?? "root",
            targetId: digest([input.clusterId, input.namespace]),
            profile,
            instructions: skills.map((s) => s.text).join("\n"),
            clusterId: input.clusterId,
            namespace: input.namespace,
            goal: [
              input.prompt.replaceAll(input.clusterId, "authorized-cluster"),
              "工具的 clusterId 固定为 authorized-cluster，命名空间 " + input.namespace + "。",
              ...parents.map((t) => t.agent + " (" + t.status + ") " + t.summary.slice(0, 2000)),
              "可验证引用：" + refs.join(", "),
            ].join("\n"),
            allowedRefs: refs,
            deadline: run.deadline,
          });
          active++;
          if (input.background) bg++;
        } catch {
          clearTimeout(timer);
          this.running.delete(task.attemptId);
          task.status = "error";
          task.summary = "Worker 不可用";
          task.endedAt = Date.now();
          this.persist(run);
          queueMicrotask(() => this.pump(id));
        }
      }
      if (!run.tasks.some(live)) this.plans.delete(planKey(run));
    }
  }

  private async revoke(entry: Execution) {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        this.deps.revoke(scopeOf(entry.run, entry.task)),
        new Promise<{ ok: false }>((resolve) => {
          timer = setTimeout(() => resolve({ ok: false }), 5000);
        }),
      ]);
    } catch {
      return { ok: false };
    } finally {
      clearTimeout(timer);
    }
  }

  private stop(t: Task) {
    if (t.status === "queued") {
      t.status = "stopped";
      t.endedAt = Date.now();
      return;
    }
    const entry = this.running.get(t.attemptId);
    if (!entry || t.status === "stopping" || entry.finishing) return;
    t.status = "stopping";
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      if (this.running.has(t.attemptId)) {
        this.abandon(t);
        t.status = "interrupted";
        t.summary = "未确认停止，已要求撤销授权";
        this.persist(entry.run);
        this.pump(entry.run.input.sessionId);
      }
    }, 5000);
    try {
      this.deps.send({ type: "investigation_stop", attemptId: t.attemptId });
    } catch {
      this.abandon(t);
      t.status = "interrupted";
      t.summary = "进程失联，停止状态未确认";
    } finally {
      void this.revoke(entry);
    }
  }
  private async issue(entry: Execution) {
    const { task, run } = entry;
    const valid = () =>
      !entry.finishing &&
      this.running.get(task.attemptId) === entry &&
      task.status === "starting" &&
      Date.now() < run.deadline;
    try {
      const current = await this.plan(run.input, run.originLeafId);
      if (!valid()) return;
      if (current.digest !== run.digest) throw new Error("配置变化");
      const grant = await this.deps.issue(
        run,
        task,
        investigationTools(current.nodes[run.tasks.indexOf(task)].profile),
      );
      if (!valid()) {
        await this.revoke(entry);
        return;
      }
      const verified = await this.plan(run.input, run.originLeafId);
      if (!valid() || verified.digest !== run.digest) {
        await this.revoke(entry);
        throw new Error("签发期间配置发生变化");
      }
      this.deps.send({ type: "investigation_lease", attemptId: task.attemptId, ...grant });
    } catch {
      await this.revoke(entry);
      if (valid()) {
        task.summary = "受限租约签发失败或权限已变化";
        this.stop(task);
      }
    }
  }
  async receive(msg: InvestigationReply) {
    if (msg.type === "investigation_preview_result") {
      this.previews.get(msg.requestId)?.(msg.text);
      this.previews.delete(msg.requestId);
      return;
    }
    const entry = this.running.get(msg.attemptId);
    if (!entry || entry.finishing) return;
    const { task, run } = entry;
    if (msg.type === "investigation_ready") {
      if (!entry.issuing && task.status === "starting") entry.issuing = this.issue(entry);
      return;
    }
    if (msg.seq <= task.seq) return;
    task.seq = msg.seq;
    if (msg.type === "investigation_progress") {
      if (task.status === "stopping") {
        if (msg.instruction) {
          task.instruction = msg.instruction;
          this.persist(run);
        }
        return;
      }
      task.status = "running";
      task.tokens = msg.tokens ?? task.tokens;
      task.toolCount = msg.toolCount ?? task.toolCount;
      if (msg.instruction) task.instruction = msg.instruction;
      this.persist(run);
      return;
    }
    entry.finishing = true;
    clearTimeout(entry.timer);
    const revoked = await this.revoke(entry);
    if (!this.running.delete(msg.attemptId)) return;
    const failed = task.summary !== "";
    task.status = !revoked.ok
      ? "interrupted"
      : failed
        ? "error"
        : task.status === "stopping"
          ? "stopped"
          : msg.status;
    task.summary = !revoked.ok ? "租约待清理，暂不可重试" : task.summary || msg.summary;
    task.endedAt = Date.now();
    task.tokens = msg.tokens;
    task.costUsd = msg.costUsd;
    task.toolCount = msg.toolCount;
    task.evidenceRefs = task.status === "done" ? msg.evidenceRefs : [];
    this.persist(run);
    this.pump(run.input.sessionId);
  }

  revokeSkill(id: string) {
    for (const [sessionId, runs] of this.history) {
      for (const run of runs) {
        const plan = this.plans.get(planKey(run));
        if (!plan?.nodes.some((n) => n.profile.skills.includes(id))) continue;
        for (const task of run.tasks) this.stop(task);
        this.persist(run);
        this.deps.send({ type: "investigation_clear", sessionId, runId: run.runId });
      }
      this.pump(sessionId);
    }
  }
  hasActive() {
    return this.managed.busy || this.running.size > 0;
  }
  interrupt(id: string, foregroundOnly = false) {
    for (const run of this.history.get(id) ?? []) {
      if (!this.plans.has(planKey(run)) || (foregroundOnly && run.input.background)) continue;
      for (const task of run.tasks) this.stop(task);
      this.persist(run);
    }
    this.pump(id);
  }
  async close(id: string, remove = false) {
    this.managed.revoke(id);
    this.closing.add(id);
    const entries = [...this.running.values()].filter((e) => e.run.input.sessionId === id);
    try {
      let storageError: unknown;
      for (const run of this.history.get(id) ?? []) {
        if (!this.plans.delete(planKey(run))) continue;
        for (const t of run.tasks)
          if (live(t)) {
            this.abandon(t);
            t.status = "interrupted";
            t.summary = "会话运行环境已关闭";
          }
        try {
          this.persist(run);
        } catch (e) {
          storageError = e;
        }
      }
      try {
        this.deps.send({ type: "investigation_clear", sessionId: id });
      } catch {
        /* Worker already exited. */
      }
      await Promise.allSettled(entries.map((entry) => this.revoke(entry)));
      if (storageError && !remove) throw storageError;
      this.history.delete(id);
      this.branches.delete(id);
      if (remove) this.files.clear(id);
    } finally {
      this.closing.delete(id);
    }
  }
  async shutdown() {
    this.managed.revoke();
    await Promise.all([...this.history.keys()].map((id) => this.close(id)));
  }
  rebind(dir: string) {
    if (this.hasActive()) throw new Error("请先停止只读调查");
    for (const id of this.history.keys())
      this.deps.send({ type: "investigation_clear", sessionId: id });
    this.history.clear();
    this.branches.clear();
    this.files = new RunFiles(dir);
  }
}

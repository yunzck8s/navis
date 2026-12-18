import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DiagnosticContextAttachmentSchema,
  type CoworkEvent,
  type K8sCompactItem,
  type SshHostSummary,
  type SshProcessItem,
} from "@navis/ipc-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CoworkManager } from "../src/main/coworkManager.js";
import { K8sBridge } from "../src/main/k8sBridge.js";
import {
  OpsDaemonClient,
  type McpApprovalDecidedEvent,
} from "../src/main/opsDaemonClient.js";
import { SkillLoader } from "../src/main/skillLoader.js";
import { SshBridge } from "../src/main/sshBridge.js";
import { VmClient } from "../src/main/vmClient.js";
import { createMinimalSyntheticPdf } from "../src/workers/pi/readPdfPipeline.js";
import type {
  AgentWorkerInboundMessage,
  AgentWorkerOutboundMessage,
} from "../src/workers/workerMessages.js";

const tmpDirs: string[] = [];

function mkTemp(prefix = "navis-p1-main-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("Phase 1 Track A (1.3) Main Process Integration", () => {
  it("skillLoader: removes 1,200-char truncation and accurately discovers enabled SKILL.md paths", () => {
    const base = mkTemp("navis-p1-skills-");
    const skillsDir = path.join(base, "skills");
    const longSkillDir = path.join(skillsDir, "long-ops-sop");
    const secondSkillDir = path.join(skillsDir, "second-sop");
    fs.mkdirSync(longSkillDir, { recursive: true });
    fs.mkdirSync(secondSkillDir, { recursive: true });

    const tailMarker = "FINAL_UNTRUNCATED_SOP_SENTINEL_2500";
    const longBody = `${"Step detail line for runbook verification.\n".repeat(45)}\n${tailMarker}`;
    expect(longBody.length).toBeGreaterThan(1800);

    const longSkillPath = path.join(longSkillDir, "SKILL.md");
    const secondSkillPath = path.join(secondSkillDir, "SKILL.md");
    fs.writeFileSync(
      longSkillPath,
      `---\nname: long-ops-sop\ndescription: Long SOP\n---\n\n${longBody}\n`,
      "utf8",
    );
    fs.writeFileSync(
      secondSkillPath,
      `---\nname: second-sop\ndescription: Second SOP\n---\n\nSecond instructions.\n`,
      "utf8",
    );
    fs.writeFileSync(
      path.join(skillsDir, "manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        skills: [
          {
            id: "long-ops-sop",
            name: "Long Ops SOP",
            description: "Full untruncated operations runbook",
            tier: "core",
            category: "ops",
            entry: "long-ops-sop/SKILL.md",
          },
          {
            id: "second-sop",
            name: "Second SOP",
            description: "Secondary skill",
            tier: "ops",
            category: "ops",
            entry: "second-sop/SKILL.md",
          },
        ],
      }),
      "utf8",
    );

    const loader = new SkillLoader({
      skillsDirs: [skillsDir],
      toggleStatePath: path.join(base, "skills-state.json"),
    });

    // Zero 1,200-char static truncation
    const prompt = loader.buildActiveSkillsPrompt();
    expect(prompt).toContain(tailMarker);
    expect(prompt.length).toBeGreaterThan(2000);

    // Accurate absolute SKILL.md discovery & progressive index
    const resolvedPaths = loader.resolveEnabledSkillPaths();
    expect(resolvedPaths).toEqual([
      path.resolve(longSkillPath),
      path.resolve(secondSkillPath),
    ]);
    expect(loader.getActiveSkillPaths()).toEqual(resolvedPaths);
    expect(loader.getActiveSkillEntries()).toEqual([
      expect.objectContaining({
        id: "long-ops-sop",
        skillMdPath: path.resolve(longSkillPath),
        baseDir: path.resolve(longSkillDir),
      }),
      expect.objectContaining({
        id: "second-sop",
        skillMdPath: path.resolve(secondSkillPath),
        baseDir: path.resolve(secondSkillDir),
      }),
    ]);
    expect(loader.buildProgressiveSkillsIndex()).toContain(
      path.resolve(longSkillPath),
    );

    // Toggling a skill removes it from resolved skillPaths immediately
    loader.toggleSkill("second-sop", false);
    expect(loader.resolveEnabledSkillPaths()).toEqual([
      path.resolve(longSkillPath),
    ]);

    // Real repo bundled skills/ discovery works and preserves full body > 1,200 chars
    const repoSkillsDir = path.resolve(process.cwd(), "../../skills");
    if (fs.existsSync(path.join(repoSkillsDir, "manifest.json"))) {
      const bundledLoader = new SkillLoader({
        skillsDirs: [repoSkillsDir],
      });
      const bundledPaths = bundledLoader.resolveEnabledSkillPaths();
      expect(bundledPaths.length).toBeGreaterThanOrEqual(4);
      for (const p of bundledPaths) {
        expect(p.endsWith("SKILL.md")).toBe(true);
        expect(fs.existsSync(p)).toBe(true);
      }
    }
  });

  it("k8sBridge & sshBridge: write structured DiagnosticContextAttachment JSON into uploads/.context/<id>.json with concise prompts", async () => {
    const base = mkTemp("navis-p1-diag-");
    const dataDir = path.join(base, "data");
    const opsDaemon = new OpsDaemonClient(dataDir);
    const vmClient = new VmClient({
      pipePath: "\\\\.\\pipe\\navis-nonexistent-p1-diag-pipe",
      bundleDir: path.join(base, "bundle"),
      stateFilePath: path.join(dataDir, "vm-state.json"),
    });
    const skillLoader = new SkillLoader({
      skillsDirs: [path.join(base, "no-skills")],
    });
    const cowork = new CoworkManager({
      dataDir,
      opsDaemon,
      vmClient,
      skillLoader,
      broadcastEvent: () => undefined,
    });

    const sentPayloads: Array<{
      sessionId: string;
      text: string;
      attachments?: string[];
    }> = [];
    cowork.sendMessage = vi.fn(async (req) => {
      sentPayloads.push({
        sessionId: req.sessionId,
        text: req.text,
        attachments: req.attachments,
      });
      return { ok: true };
    });

    try {
      // 1. K8s diagnosis -> uploads/.context/diag-k8s-*.json
      const podItem: K8sCompactItem = {
        uid: "pod-diag-1",
        name: "checkout-7d9f",
        namespace: "payments",
        kind: "Pod",
        apiVersion: "v1",
        gvr: "v1/pods",
        creationTimestamp: "2026-12-17T10:00:00Z",
        labels: { app: "checkout" },
        annotations: {},
        status: "CrashLoopBackOff",
        summary: {},
        warnings: ["Back-off restarting failed container"],
        raw: {
          apiVersion: "v1",
          kind: "Pod",
          metadata: { name: "checkout-7d9f", namespace: "payments" },
          status: {
            phase: "Running",
            containerStatuses: [
              {
                name: "checkout",
                ready: false,
                restartCount: 7,
                lastState: { terminated: { reason: "OOMKilled", exitCode: 137 } },
              },
            ],
          },
        },
      };

      const k8sBridge = new K8sBridge({
        opsDaemon: {
          onK8sStateEvent: () => () => undefined,
          reestablishK8s: async () => ({ ok: true }),
          getK8sResource: async () => podItem,
          listK8sResources: async () => [],
          getK8sPodLogs: async (
            _c: string,
            _ns: string,
            _pod: string,
            opts?: { previous?: boolean },
          ) => ({
            entries: [
              {
                tsMs: 1700000000000,
                container: "checkout",
                line: opts?.previous
                  ? "fatal error: runtime: out of memory"
                  : "booting checkout service",
              },
            ],
          }),
        } as unknown as OpsDaemonClient,
        cowork,
        getMainWindow: () => null,
        powerMonitor: { on: () => undefined, removeListener: () => undefined },
      });

      const k8sRes = await k8sBridge.sendToCoworkDiagnosis({
        clusterId: "prod-eks",
        clusterName: "prod-eks",
        gvr: "v1/pods",
        kind: "Pod",
        name: "checkout-7d9f",
        namespace: "payments",
        triggerSource: "logs",
      });
      expect(k8sRes.ok).toBe(true);
      const k8sSession = cowork.getSession(k8sRes.sessionId);
      expect(k8sSession).not.toBeNull();
      const k8sMsg = sentPayloads[0];
      expect(k8sMsg.attachments).toHaveLength(1);
      expect(k8sMsg.attachments?.[0]).toMatch(
        /^uploads\/\.context\/diag-k8s-[0-9a-f-]+\.json$/,
      );
      expect(k8sMsg.text.length).toBeLessThan(600);
      expect(k8sMsg.text).not.toContain("<details>");

      const k8sSnapFile = path.join(
        k8sSession!.workspaceDir,
        ...k8sMsg.attachments![0].split("/"),
      );
      expect(fs.existsSync(k8sSnapFile)).toBe(true);
      const k8sParsed = DiagnosticContextAttachmentSchema.parse(
        JSON.parse(fs.readFileSync(k8sSnapFile, "utf8")),
      );
      expect(k8sParsed).toMatchObject({
        domain: "k8s",
        envTag: "prod",
        title: "Pod/checkout-7d9f",
        subtitle: "prod-eks / payments",
        triggerSource: "pod_logs",
        snapshotFilePath: k8sMsg.attachments![0],
        returnAnchor: {
          domain: "k8s",
          clusterId: "prod-eks",
          gvr: "v1/pods",
          kind: "Pod",
          name: "checkout-7d9f",
          namespace: "payments",
          tab: "logs",
        },
      });

      // 2. SSH diagnosis -> uploads/.context/diag-ssh-*.json
      const hostSummary: SshHostSummary = {
        id: "host-prod-api",
        title: "prod-api-01",
        host: "10.0.2.10",
        port: 22,
        username: "ops",
        authType: "agent",
        hasSecret: false,
        hasPassphrase: false,
        envTag: "prod",
        source: "manual",
        favorite: false,
        connectCount: 1,
        proxyJumpChain: [],
        disableProxy: false,
        forwardAgent: false,
        verifyHostKey: true,
        options: {},
        note: "",
        latencyMs: 18,
        status: "connected",
      };
      const procs: SshProcessItem[] = [
        {
          pid: 9001,
          ppid: 1,
          user: "nginx",
          stat: "R",
          cpuPercent: 88.5,
          memPercent: 12.1,
          rssBytes: 256_000_000,
          command: "nginx -g daemon off; --token=SECRET_SHOULD_REDACT",
        },
      ];

      const sshBridge = new SshBridge({
        opsDaemon: {
          onSshStateEvent: () => () => undefined,
          ssh: {
            listHosts: async () => [hostSummary],
            listProcesses: async () => procs,
            reestablishAll: async () => ({ ok: true }),
          },
        } as unknown as OpsDaemonClient,
        cowork,
        getMainWindow: () => null,
        powerMonitor: { on: () => undefined, removeListener: () => undefined },
      });

      const sshRes = await sshBridge.sendToCoworkDiagnosis({
        hostId: "host-prod-api",
        currentCwd: "/etc/nginx",
        includeMetricsSnapshot: true,
        triggerSource: "command_block",
        commandBlock: {
          command: "nginx -t",
          exitCode: 1,
          output: "password=SUPER_SECRET\nnginx: configuration file test failed",
        },
      });
      expect(sshRes.ok).toBe(true);
      const sshSession = cowork.getSession(sshRes.sessionId);
      expect(sshSession).not.toBeNull();
      const sshMsg = sentPayloads[1];
      expect(sshMsg.attachments).toHaveLength(1);
      expect(sshMsg.attachments?.[0]).toMatch(
        /^uploads\/\.context\/diag-ssh-[0-9a-f-]+\.json$/,
      );
      expect(sshMsg.text.length).toBeLessThan(600);
      expect(sshMsg.text).not.toContain("<details>");
      expect(sshMsg.text).not.toContain("SUPER_SECRET");
      expect(sshMsg.text).not.toContain("SECRET_SHOULD_REDACT");

      const sshSnapFile = path.join(
        sshSession!.workspaceDir,
        ...sshMsg.attachments![0].split("/"),
      );
      expect(fs.existsSync(sshSnapFile)).toBe(true);
      const sshSnapRaw = fs.readFileSync(sshSnapFile, "utf8");
      expect(sshSnapRaw).not.toContain("SUPER_SECRET");
      expect(sshSnapRaw).not.toContain("SECRET_SHOULD_REDACT");
      const sshParsed = DiagnosticContextAttachmentSchema.parse(
        JSON.parse(sshSnapRaw),
      );
      expect(sshParsed).toMatchObject({
        domain: "ssh",
        envTag: "prod",
        triggerSource: "ssh_failed_cmd",
        snapshotFilePath: sshMsg.attachments![0],
        returnAnchor: {
          domain: "ssh",
          hostId: "host-prod-api",
          cwd: "/etc/nginx",
        },
      });
    } finally {
      cowork.dispose();
      opsDaemon.stop();
      vmClient.dispose();
    }
  });

  it("coworkManager R21: rolls back already-issued model lease on partial multi-lease failure (0 active server leases) and tracks failed revocations in retry queue", async () => {
    const base = mkTemp("navis-p1-r21-");
    const dataDir = path.join(base, "data");
    const opsDaemon = new OpsDaemonClient(dataDir);
    await opsDaemon.saveProfile({
      id: "deepseek",
      name: "DeepSeek",
      track: "api-key",
      provider: "deepseek",
      protocol: "anthropic",
      baseUrl: "https://api.deepseek.com/anthropic",
      model: "deepseek-chat",
      authHeader: "bearer",
      apiKey: "sk-r21-never-leak",
    });

    const activeServerLeases = new Set<string>();
    let leaseCounter = 0;
    let failMcpLease = false;
    let failRevokeOnce = false;

    Object.defineProperty(opsDaemon, "isConnected", {
      configurable: true,
      get: () => true,
    });
    opsDaemon.registerSessionIdentity = async (req) => ({
      id: req.id,
      workspaceDir: req.workspaceDir,
      readOnly: Boolean(req.readOnly),
    });
    opsDaemon.createProxyLease = async (_sid, profileId) => {
      leaseCounter += 1;
      const tok = `model-tok-${profileId}-${leaseCounter}`;
      activeServerLeases.add(tok);
      // Intentionally omit mcpUrl/mcpToken so Step 2 must acquire a separate MCP lease
      return {
        leaseToken: tok,
        proxyBaseUrl: `http://127.0.0.1:18080/proxy/${profileId}`,
      };
    };
    opsDaemon.createMcpLease = async () => {
      if (failMcpLease) {
        throw new Error("MCP lease issuance failed (503)");
      }
      leaseCounter += 1;
      const tok = `mcp-tok-${leaseCounter}`;
      activeServerLeases.add(tok);
      return { url: "http://127.0.0.1:18080/mcp", token: tok };
    };
    opsDaemon.revokeLease = async (tok) => {
      if (failRevokeOnce) {
        failRevokeOnce = false;
        throw new Error("Transient daemon revoke 503");
      }
      activeServerLeases.delete(tok);
      return true;
    };

    const vmClient = new VmClient({
      pipePath: "\\\\.\\pipe\\navis-nonexistent-p1-r21-pipe",
      bundleDir: path.join(base, "bundle"),
      stateFilePath: path.join(dataDir, "vm-state.json"),
    });
    const skillLoader = new SkillLoader({
      skillsDirs: [path.join(base, "no-skills")],
    });
    const workerSent: AgentWorkerInboundMessage[] = [];
    let workerListener: ((msg: AgentWorkerOutboundMessage) => void) | undefined;

    const mgr = new CoworkManager({
      dataDir,
      opsDaemon,
      vmClient,
      skillLoader,
      agentWorker: {
        postMessage: (m) => workerSent.push(m),
        onMessage: (h) => {
          workerListener = h;
        },
      },
      broadcastEvent: () => undefined,
    });

    try {
      const session = await mgr.createSession({
        title: "R21 Partial Rollback",
        profileId: "deepseek",
      });

      // 1. Partial failure during startOrUpdateAgentSession: model lease issued -> MCP lease throws -> model lease rolled back immediately!
      failMcpLease = true;
      const sendFail = await mgr.sendMessage({
        sessionId: session.id,
        text: "Should roll back partial lease",
      });
      expect(sendFail.ok).toBe(false);
      expect(activeServerLeases.size).toBe(0);
      expect(mgr.getRegisteredTaskLeases(session.id)).toEqual([]);

      // 2. Partial failure across subagent taskScope: model lease issued -> acquire_mcp_lease fails -> already-issued model lease rolled back!
      const subScope = `${session.id}:sub-partial-1`;
      const modelAcq = await mgr.acquireScopedModelLease({
        sessionId: session.id,
        profileId: "deepseek",
        taskScope: subScope,
        readOnly: true,
      });
      expect(activeServerLeases.has(modelAcq.endpoint.leaseToken)).toBe(true);
      expect(mgr.getRegisteredTaskLeases(subScope)).toEqual([
        modelAcq.endpoint.leaseToken,
      ]);

      await expect(
        mgr.acquireScopedMcpLease({
          sessionId: session.id,
          taskScope: subScope,
          readOnly: true,
        }),
      ).rejects.toThrow(/MCP lease issuance failed/);
      // Immediately rolled back -> 0 active server leases!
      expect(activeServerLeases.size).toBe(0);
      expect(mgr.getRegisteredTaskLeases(subScope)).toEqual([]);

      // 3. Revocation failure -> tracked in pendingLeaseRevocations retry queue & succeeds on flush!
      failMcpLease = false;
      const retryScope = `${session.id}:sub-retry-2`;
      const leased = await mgr.acquireScopedTaskLeases({
        sessionId: session.id,
        profileId: "deepseek",
        taskScope: retryScope,
        readOnly: true,
      });
      expect(activeServerLeases.size).toBe(2);
      expect(mgr.getRegisteredTaskLeases(retryScope)).toHaveLength(2);

      // Fail first revocation attempt via host RPC `revoke_task_scope_leases`
      failRevokeOnce = true;
      workerListener?.({
        type: "host_rpc_request",
        requestId: "rpc-revoke-retry-1",
        sessionId: session.id,
        method: "revoke_task_scope_leases",
        params: {
          taskScope: retryScope,
          tokens: [leased.acquired.endpoint.leaseToken],
        },
      });
      await new Promise((r) => setTimeout(r, 25));

      const revokeReply = workerSent.find(
        (m) =>
          m.type === "host_rpc_response" &&
          m.requestId === "rpc-revoke-retry-1",
      );
      expect(revokeReply?.type).toBe("host_rpc_response");
      if (revokeReply?.type === "host_rpc_response") {
        expect(revokeReply.error).toContain("Transient daemon revoke 503");
      }

      const pendingQueue = mgr.getPendingLeaseRevocations();
      expect(pendingQueue).toHaveLength(1);
      expect(pendingQueue[0].taskScope).toBe(retryScope);
      expect(pendingQueue[0].tokens).toContain(
        leased.acquired.endpoint.leaseToken,
      );
      expect(pendingQueue[0].attempts).toBe(1);
      expect(activeServerLeases.size).toBe(1);

      // Flushing retry queue revokes the remaining failed token cleanly -> 0 active server leases
      const flushRes = await mgr.flushPendingLeaseRevocations();
      expect(flushRes).toEqual({ flushed: 1, remaining: 0 });
      expect(mgr.getPendingLeaseRevocations()).toEqual([]);
      expect(activeServerLeases.size).toBe(0);

      // Worker-supplied tokens cannot expand the cleanup scope. Include a
      // rotation issued to A that the Worker does not know about yet.
      const acquire = (taskScope: string) =>
        mgr.acquireScopedModelLease({
          sessionId: session.id,
          profileId: "deepseek",
          taskScope,
        });
      const parent = await acquire(session.id);
      const sibling = await acquire(`${session.id}:sub-B`);
      const scopeA = `${session.id}:sub-A`;
      const child = await acquire(scopeA);
      const rotated = await acquire(scopeA);
      const otherTokens = [parent.endpoint.leaseToken, sibling.endpoint.leaseToken];
      workerListener?.({
        type: "host_rpc_request",
        requestId: "rpc-cleanup-sub-A",
        sessionId: session.id,
        method: "revoke_task_scope_leases",
        params: { taskScope: scopeA, tokens: [...otherTokens, child.endpoint.leaseToken] },
      });
      await vi.waitFor(() => {
        expect(activeServerLeases.has(rotated.endpoint.leaseToken)).toBe(false);
      });
      expect(activeServerLeases).toEqual(new Set(otherTokens));
      expect(mgr.getRegisteredTaskLeases(scopeA)).toEqual([]);
      expect(mgr.getPendingLeaseRevocations()).toEqual([]);

      // Stop races a lease request the Worker abandoned before receiving its token.
      const scopeC = `${session.id}:sub-C`;
      let releaseIssue!: () => void;
      const gate = new Promise<void>((resolve) => { releaseIssue = resolve; });
      const issue = opsDaemon.createProxyLease.bind(opsDaemon);
      opsDaemon.createProxyLease = async (...args) => {
        await gate;
        return issue(...args);
      };
      workerListener?.({
        type: "host_rpc_request",
        requestId: "rpc-issue-sub-C",
        sessionId: session.id,
        method: "acquire_model_lease",
        params: { taskScope: scopeC, profileId: "deepseek" },
      });
      workerListener?.({
        type: "host_rpc_request",
        requestId: "rpc-stop-sub-C",
        sessionId: session.id,
        method: "revoke_task_scope_leases",
        params: { taskScope: scopeC, tokens: [] },
      });
      releaseIssue();
      await vi.waitFor(() => {
        expect(workerSent).toContainEqual(expect.objectContaining({
          requestId: "rpc-stop-sub-C",
          result: { ok: true, revokedCount: 1, failedTokens: [] },
        }));
      });
      expect(activeServerLeases).toEqual(new Set(otherTokens));
    } finally {
      mgr.dispose();
      opsDaemon.stop();
      vmClient.dispose();
    }
  });

  it("coworkManager: converges Go approval.decided (approved/rejected/cancelled/timed_out) idempotently keyed by approvalId/invocationId/toolCallId", async () => {
    const base = mkTemp("navis-p1-decided-");
    const dataDir = path.join(base, "data");
    const opsDaemon = new OpsDaemonClient(dataDir);
    const decidedListeners = new Set<(ev: McpApprovalDecidedEvent) => void>();
    opsDaemon.onMcpApprovalDecided = (cb) => {
      decidedListeners.add(cb);
      return () => decidedListeners.delete(cb);
    };
    const emitGoDecided = (ev: McpApprovalDecidedEvent) => {
      for (const cb of decidedListeners) cb(ev);
    };

    const vmClient = new VmClient({
      pipePath: "\\\\.\\pipe\\navis-nonexistent-p1-decided-pipe",
      bundleDir: path.join(base, "bundle"),
      stateFilePath: path.join(dataDir, "vm-state.json"),
    });
    const skillLoader = new SkillLoader({
      skillsDirs: [path.join(base, "no-skills")],
    });
    const events: CoworkEvent[] = [];

    const mgr = new CoworkManager({
      dataDir,
      opsDaemon,
      vmClient,
      skillLoader,
      broadcastEvent: (ev) => events.push(ev),
    });

    try {
      const session = await mgr.createSession({ title: "Approval Convergence" });
      const now = new Date().toISOString();

      const outcomes = [
        { id: "apr-1", inv: "inv-1", tc: "tc-1", outcome: "approved" as const },
        { id: "apr-2", inv: "inv-2", tc: "tc-2", outcome: "rejected" as const },
        { id: "apr-3", inv: "inv-3", tc: "tc-3", outcome: "cancelled" as const },
        { id: "apr-4", inv: "inv-4", tc: "tc-4", outcome: "timed_out" as const },
      ];

      for (const item of outcomes) {
        mgr.registerExternalMcpApproval({
          id: item.id,
          sessionId: session.id,
          requestId: `req-${item.id}`,
          toolCallId: item.tc,
          invocationId: item.inv,
          kind: "mcp_mutating",
          toolName: "k8s_scale",
          title: `Scale ${item.id}`,
          summary: "Scale deployment",
          input: { replicas: 3 },
          riskLevel: "high",
          createdAt: now,
        });
      }
      expect(mgr.listPendingApprovals().approvals).toHaveLength(4);

      // Emit each outcome (some matched by invocationId!) + duplicate replay to prove idempotency
      emitGoDecided({
        approvalId: "apr-1",
        sessionId: session.id,
        invocationId: "inv-1",
        toolCallId: "tc-1",
        outcome: "approved",
        timestamp: now,
      });
      emitGoDecided({
        approvalId: "apr-2",
        sessionId: session.id,
        invocationId: "inv-2",
        toolCallId: "tc-2",
        outcome: "rejected",
        reason: "operator denied",
        timestamp: now,
      });
      // Match by invocationId even when approvalId differs or is aliased
      emitGoDecided({
        approvalId: "apr-3-alias",
        sessionId: session.id,
        invocationId: "inv-3",
        outcome: "cancelled",
        reason: "user stopped turn",
        timestamp: now,
      });
      emitGoDecided({
        approvalId: "apr-4",
        sessionId: session.id,
        invocationId: "inv-4",
        toolCallId: "tc-4",
        outcome: "timed_out",
        reason: "5m approval timeout",
        timestamp: now,
      });

      // Duplicate replays by approvalId and by invocationId MUST NOT emit extra events
      emitGoDecided({
        approvalId: "apr-4",
        sessionId: session.id,
        outcome: "timed_out",
        timestamp: now,
      });
      emitGoDecided({
        approvalId: "apr-3",
        sessionId: session.id,
        invocationId: "inv-3",
        outcome: "cancelled",
        timestamp: now,
      });

      expect(mgr.listPendingApprovals().approvals).toHaveLength(0);
      expect(mgr.getSession(session.id)?.pendingApprovals).toBe(0);
      expect(mgr.getSession(session.id)?.status).toBe("running");

      const resolvedEvents = events.filter(
        (e): e is Extract<CoworkEvent, { type: "approval.resolved" }> =>
          e.type === "approval.resolved",
      );
      expect(resolvedEvents).toHaveLength(4);
      expect(resolvedEvents.map((e) => e.outcome)).toEqual([
        "approved",
        "rejected",
        "cancelled",
        "timed_out",
      ]);
      expect(resolvedEvents[2]).toMatchObject({
        approvalId: "apr-3",
        invocationId: "inv-3",
        toolCallId: "tc-3",
        outcome: "cancelled",
      });
    } finally {
      mgr.dispose();
      opsDaemon.stop();
      vmClient.dispose();
    }
  });

  it("coworkManager: forwards all frozen 0.3 EIPC channels, persists activeLeafId on session.tree.updated, isolates forkSession, passes skillPaths & immutable readOnlySession, and hooks PDF upload metadata", async () => {
    const base = mkTemp("navis-p1-channels-");
    const dataDir = path.join(base, "data");
    const skillsDir = path.join(base, "skills");
    fs.mkdirSync(path.join(skillsDir, "triage"), { recursive: true });
    const triageSkillPath = path.join(skillsDir, "triage", "SKILL.md");
    fs.writeFileSync(
      triageSkillPath,
      "---\nname: triage\ndescription: Triage\n---\n\nFull SOP content.\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(skillsDir, "manifest.json"),
      JSON.stringify({
        skills: [
          {
            id: "triage",
            name: "Triage",
            description: "Triage SOP",
            entry: "triage/SKILL.md",
          },
        ],
      }),
      "utf8",
    );

    const opsDaemon = new OpsDaemonClient(dataDir);
    await opsDaemon.saveProfile({
      id: "ollama-local",
      name: "Ollama Local",
      track: "api-key",
      provider: "ollama",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5-coder:32b",
      modelSpecs: [
        { id: "qwen2.5-coder:32b", enabled: true, capabilities: ["tools"] },
        { id: "deepseek-r1:14b", enabled: true, capabilities: ["vision"] },
      ],
      authHeader: "none",
    });

    const vmClient = new VmClient({
      pipePath: "\\\\.\\pipe\\navis-nonexistent-p1-ch-pipe",
      bundleDir: path.join(base, "bundle"),
      stateFilePath: path.join(dataDir, "vm-state.json"),
    });
    const skillLoader = new SkillLoader({ skillsDirs: [skillsDir] });
    const workerSent: AgentWorkerInboundMessage[] = [];
    let workerListener: ((msg: AgentWorkerOutboundMessage) => void) | undefined;

    const mgr = new CoworkManager({
      dataDir,
      opsDaemon,
      vmClient,
      skillLoader,
      agentWorker: {
        postMessage: (m) => {
          workerSent.push(m);
          queueMicrotask(() => {
            if (m.type === "dispatch_next_queued") {
              workerListener?.({
                type: "dispatch_next_queued_result",
                requestId: m.requestId,
                sessionId: m.sessionId,
                ok: true,
              });
            } else if (
              m.type === "queue_followup" ||
              m.type === "reorder_queue" ||
              m.type === "update_queued" ||
              m.type === "promote_queued_to_steer" ||
              m.type === "resume_queue" ||
              m.type === "remove_queued"
            ) {
              if (!m.requestId) throw new Error("Missing queue request ID");
              workerListener?.({
                type: "queue_mutation_result",
                requestId: m.requestId,
                sessionId: m.sessionId,
                ok: true,
                items: [
                  {
                    id: "q-1",
                    text: "Updated follow-up",
                    createdAt: "2026-12-17T10:00:00Z",
                    status: "queued",
                  },
                ],
              });
            } else if (m.type === "get_context_snapshot") {
              workerListener?.({
                type: "context_snapshot_result",
                requestId: m.requestId,
                sessionId: m.sessionId,
                snapshot: {
                  contextWindow: 128_000,
                  totalTokens: 14_200,
                  percent: 11.1,
                  breakdown: {
                    systemAndRules: 2_200,
                    history: 8_000,
                    toolCache: 3_000,
                    reasoning: 1_000,
                  },
                  loadedAgentsFiles: [],
                  activeSkills: [
                    {
                      id: "triage",
                      name: "Triage",
                      path: triageSkillPath,
                    },
                  ],
                  compactionAnchors: [],
                },
              });
            } else if (m.type === "get_session_tree") {
              workerListener?.({
                type: "session_tree_result",
                requestId: m.requestId,
                sessionId: m.sessionId,
                tree: {
                  sessionId: m.sessionId,
                  activeLeafId: "leaf-2",
                  branchCount: 2,
                  nodes: [
                    {
                      id: "leaf-1",
                      parentId: null,
                      type: "message",
                      role: "user",
                      timestamp: "2026-12-17T10:00:00Z",
                      children: ["leaf-2"],
                      isActiveBranch: true,
                    },
                    {
                      id: "leaf-2",
                      parentId: "leaf-1",
                      type: "message",
                      role: "assistant",
                      timestamp: "2026-12-17T10:00:02Z",
                      children: [],
                      isActiveBranch: true,
                    },
                  ],
                },
              });
            } else if (m.type === "navigate_branch") {
              workerListener?.({
                type: "navigate_branch_result",
                requestId: m.requestId,
                sessionId: m.sessionId,
                ok: true,
                activeLeafId: m.targetEntryId,
              });
            } else if (m.type === "fork_session") {
              // Simulate Pi worker writing isolated pi-session.jsonl into targetWorkspaceDir
              fs.writeFileSync(
                path.join(m.targetWorkspaceDir, "pi-session.jsonl"),
                `${JSON.stringify({ type: "session", version: 3, id: m.targetSessionId })}\n`,
                "utf8",
              );
              workerListener?.({
                type: "fork_session_result",
                requestId: m.requestId,
                sessionId: m.sessionId,
                ok: true,
                targetSessionId: m.targetSessionId,
                activeLeafId: m.fromEntryId,
              });
            } else if (m.type === "compact_session") {
              workerListener?.({
                type: "compact_result",
                requestId: m.requestId,
                sessionId: m.sessionId,
                ok: true,
                compacted: true,
                beforeTokens: 20_000,
                afterTokens: 5_000,
                summary: `Focused: ${m.customInstructions ?? "default"}`,
              });
            }
          });
        },
        onMessage: (h) => {
          workerListener = h;
        },
      },
      broadcastEvent: () => undefined,
    });

    try {
      // 1. Read-only Cron session forwards `readOnlySession: true` + `skillPaths` and refuses bypass escalation
      const schedule = mgr.createSchedule({
        name: "RO Audit",
        cron: "0 * * * *",
        prompt: "Inspect cluster read-only",
        profileId: "ollama-local",
        readOnly: true,
      });
      const cronRun = await mgr.runScheduleNow(schedule.id);
      expect(cronRun.ok).toBe(true);
      const cronId = cronRun.sessionId!;

      const startMsg = workerSent.find(
        (m): m is Extract<AgentWorkerInboundMessage, { type: "start_or_update_session" }> =>
          m.type === "start_or_update_session" && m.sessionId === cronId,
      );
      expect(startMsg).toBeDefined();
      expect(startMsg?.readOnlySession).toBe(true);
      // Missing metadata must not request an explicit Pi resetLeaf() on open.
      expect(startMsg?.activeLeafId).toBeUndefined();
      expect(startMsg?.skillPaths).toEqual([path.resolve(triageSkillPath)]);

      const afterBypassAttempt = await mgr.setPermissionMode({
        sessionId: cronId,
        mode: "bypass",
      });
      expect(mgr.isSessionReadOnly(cronId)).toBe(true);
      expect(afterBypassAttempt.readOnlySession).toBe(true);
      expect(afterBypassAttempt.permissionMode).toBe("ask");

      // 2. Persist `activeLeafId` into `session.json` immediately on `session.tree.updated`
      workerListener?.({
        type: "event",
        event: {
          type: "session.tree.updated",
          sessionId: cronId,
          timestamp: new Date().toISOString(),
          activeLeafId: "leaf-persisted-42",
          branchCount: 2,
        },
      });
      const persistedSessionJson = JSON.parse(
        fs.readFileSync(
          path.join(mgr.getSession(cronId)!.workspaceDir, "session.json"),
          "utf8",
        ),
      ) as { activeLeafId?: string | null; readOnlySession?: boolean };
      expect(persistedSessionJson.activeLeafId).toBe("leaf-persisted-42");
      expect(persistedSessionJson.readOnlySession).toBe(true);

      // 3. Forward all frozen 0.3 queue / context / tree / branch / compact / regenerate channels
      const queued = {
        sessionId: cronId, itemId: "q-1", text: "Updated follow-up", attachments: ["notes.txt"],
      };
      expect((await mgr.enqueueFollowUp(queued)).ok).toBe(true);
      expect(workerSent.at(-1)).toMatchObject({ type: "queue_followup", ...queued });
      expect(
        await mgr.dispatchNextQueued({
          sessionId: cronId,
          expectedItemId: "q-1",
          turnId: "turn-2",
        }),
      ).toEqual({ ok: true });
      workerListener?.({
        type: "event",
        event: {
          type: "queue.started", sessionId: cronId, timestamp: new Date().toISOString(),
          turnId: "turn-2", entryId: "q-1", text: queued.text, attachments: queued.attachments,
        },
      });
      expect(mgr.getSession(cronId)?.timeline.at(-1)).toMatchObject({
        id: "q-1", kind: "user", text: queued.text, attachments: queued.attachments,
      });
      expect(
        (
          await mgr.reorderQueue({
            sessionId: cronId,
            orderedIds: ["q-2", "q-1"],
          })
        ).ok,
      ).toBe(true);
      expect(
        (
          await mgr.updateQueued({
            sessionId: cronId,
            itemId: "q-1",
            text: "Updated follow-up",
          })
        ).ok,
      ).toBe(true);
      expect(
        (
          await mgr.promoteQueuedToSteer({
            sessionId: cronId,
            itemId: "q-1",
          })
        ).ok,
      ).toBe(true);
      expect((await mgr.resumeQueue({ sessionId: cronId })).ok).toBe(true);
      expect(
        (
          await mgr.removeQueued({
            sessionId: cronId,
            itemId: "q-1",
          })
        ).ok,
      ).toBe(true);

      const ctxSnap = await mgr.getContextSnapshot(cronId);
      expect(ctxSnap.contextWindow).toBe(128_000);
      expect(ctxSnap.totalTokens).toBe(14_200);
      expect(ctxSnap.activeSkills).toHaveLength(1);

      const treeSnap = await mgr.getSessionTree(cronId);
      expect(treeSnap.activeLeafId).toBe("leaf-2");
      expect(treeSnap.branchCount).toBe(2);

      const navRes = await mgr.navigateBranch({
        sessionId: cronId,
        targetEntryId: "leaf-nav-99",
      });
      expect(navRes).toEqual({ ok: true, activeLeafId: "leaf-nav-99" });
      expect(mgr.getSession(cronId)?.activeLeafId).toBe("leaf-nav-99");

      const compactRes = await mgr.compactSession(
        cronId,
        "Preserve K8s pod OOM details",
      );
      expect(compactRes.ok).toBe(true);
      expect(compactRes.summary).toBe("Focused: Preserve K8s pod OOM details");

      // Mark turn idle so regenerateTurn is allowed
      workerListener?.({
        type: "event",
        event: {
          type: "turn.done",
          sessionId: cronId,
          timestamp: new Date().toISOString(),
        },
      });
      const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
      const upload = { sessionId: cronId, name: "screen.png", mimeType: "image/png", dataBase64: png };
      await mgr.uploadPastedFile(upload);
      await mgr.uploadPastedFile({ ...upload, name: "unrelated.png" });
      const edit = { sessionId: cronId, entryId: "q-1", text: "check", attachments: ["screen.png"] };
      const original = structuredClone(mgr.getSession(cronId)?.timeline);
      await expect(mgr.editAndResend(edit)).rejects.toThrow("不支持图片");
      expect(mgr.getSession(cronId)?.timeline).toEqual(original);
      await mgr.setModel({ sessionId: cronId, profileId: "ollama-local", model: "deepseek-r1:14b" });
      await expect(mgr.editAndResend({ ...edit, attachments: ["missing.png"] })).rejects.toThrow();
      expect(mgr.getSession(cronId)?.timeline).toEqual(original);
      expect((await mgr.editAndResend(edit)).ok).toBe(true);
      workerListener?.({
        type: "event",
        event: { type: "turn.done", sessionId: cronId, timestamp: new Date().toISOString() },
      });
      await expect(mgr.regenerateTurn({
        sessionId: cronId, model: "qwen2.5-coder:32b",
      })).rejects.toThrow("不支持图片");
      const regenRes = await mgr.regenerateTurn({
        sessionId: cronId,
        profileId: "ollama-local",
        model: "deepseek-r1:14b",
        effort: "max",
      });
      expect(regenRes.ok).toBe(true);
      const regenMsg = workerSent.find((m) => m.type === "regenerate_turn");
      expect(regenMsg).toMatchObject({
        type: "regenerate_turn",
        sessionId: cronId,
        profileId: "ollama-local",
        model: "deepseek-r1:14b",
        effort: "max",
      });

      // 4. `forkSession` isolates target workspace + session.json + transcript.jsonl without mutating source
      const sourceBefore = JSON.stringify(mgr.getSession(cronId));
      const sourceSessionFileBefore = fs.readFileSync(
        path.join(mgr.getSession(cronId)!.workspaceDir, "session.json"),
        "utf8",
      );
      const forkRes = await mgr.forkSession({
        sessionId: cronId,
        fromEntryId: "leaf-nav-99",
        title: "Isolated Fork",
      });
      expect(forkRes.ok).toBe(true);
      expect(forkRes.session).toBeDefined();
      const forked = forkRes.session!;
      expect(forked.uploads.map((file) => file.name)).toEqual(["screen.png"]);
      expect(mgr.readUploadedImage(forked.id, "screen.png").data.toString("base64")).toBe(png);
      expect(forked.id).not.toBe(cronId);
      expect(forked.workspaceDir).not.toBe(mgr.getSession(cronId)?.workspaceDir);
      expect(forked.activeLeafId).toBe("leaf-nav-99");
      expect(fs.existsSync(path.join(forked.workspaceDir, "session.json"))).toBe(
        true,
      );
      expect(
        fs.existsSync(path.join(forked.workspaceDir, "transcript.jsonl")),
      ).toBe(true);
      expect(
        fs.existsSync(path.join(forked.workspaceDir, "pi-session.jsonl")),
      ).toBe(true);

      // Source session completely untouched!
      expect(JSON.stringify(mgr.getSession(cronId))).toBe(sourceBefore);
      expect(
        fs.readFileSync(
          path.join(mgr.getSession(cronId)!.workspaceDir, "session.json"),
          "utf8",
        ),
      ).toBe(sourceSessionFileBefore);

      // 5. PDF uploads/ metadata hook records pageCount & pdfStatus cleanly (valid & corrupted)
      const validPdfPath = path.join(base, "postmortem.pdf");
      fs.writeFileSync(
        validPdfPath,
        createMinimalSyntheticPdf("Navis Incident Postmortem"),
      );
      const corruptPdfPath = path.join(base, "corrupt.pdf");
      fs.writeFileSync(corruptPdfPath, Buffer.from("NOT_A_REAL_PDF_STREAM"));

      const uploaded = await mgr.uploadFiles({
        sessionId: forked.id,
        filePaths: [validPdfPath, corruptPdfPath],
      });
      expect(uploaded).toHaveLength(2);
      const okPdf = uploaded.find((u) => u.name === "postmortem.pdf");
      const badPdf = uploaded.find((u) => u.name === "corrupt.pdf");
      expect(okPdf).toMatchObject({
        mimeType: "application/pdf",
        pageCount: 1,
        pdfStatus: "ready",
      });
      expect(badPdf).toMatchObject({
        mimeType: "application/pdf",
        pdfStatus: "error",
      });
      expect(badPdf?.pdfError).toBeTruthy();

      const pastedPdf = await mgr.uploadPastedFile({
        sessionId: forked.id,
        name: "pasted-brief.pdf",
        mimeType: "application/pdf",
        dataBase64: createMinimalSyntheticPdf("Pasted Brief").toString("base64"),
      });
      expect(pastedPdf).toMatchObject({
        pageCount: 1,
        pdfStatus: "ready",
      });
    } finally {
      mgr.dispose();
      opsDaemon.stop();
      vmClient.dispose();
    }
  });
});

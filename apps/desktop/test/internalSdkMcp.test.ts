import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CoworkEvent } from "@navis/ipc-contract";
import { afterEach, describe, expect, it } from "vitest";
import { CoworkManager } from "../src/main/coworkManager.js";
import { createCoworkInternalServers } from "../src/main/internalMcp/coworkSdkServer.js";
import {
  createSdkMcpServer,
  INTERNAL_AUTO_ALLOW_MCP_TOOLS,
  SdkMcpRegistry,
} from "../src/main/internalMcp/sdkMcpHost.js";
import { OpsDaemonClient } from "../src/main/opsDaemonClient.js";
import { SkillLoader } from "../src/main/skillLoader.js";
import { VmClient } from "../src/main/vmClient.js";
import type {
  AgentWorkerInboundMessage,
  AgentWorkerOutboundMessage,
  McpWorkerInboundMessage,
  McpWorkerOutboundMessage,
} from "../src/workers/workerMessages.js";

const tmpDirs: string[] = [];

function mkTemp(prefix = "navis-sdk-mcp-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("In-process SdkMcpHost & Cowork internal servers bridged via agentRuntimeWorker", () => {
  it("handles JSON-RPC 2.0 initialize, notifications/initialized, ping, tools/list, and tools/call errors cleanly", async () => {
    const srv = createSdkMcpServer({
      name: "test-sdk",
      version: "1.2.3",
      tools: [
        {
          name: "echo",
          description: "Echo message",
          inputSchema: {
            type: "object",
            properties: { text: { type: "string" } },
            required: ["text"],
          },
          annotations: { readOnlyHint: true },
          handler: (args, ctx) => ({
            content: [{ type: "text", text: `${ctx.sessionId}:${String(args.text ?? "")}` }],
          }),
        },
        {
          name: "boom",
          description: "Throws error",
          inputSchema: { type: "object", properties: {} },
          handler: () => {
            throw new Error("simulated failure");
          },
        },
      ],
    });

    const reg = new SdkMcpRegistry([srv]);
    expect(reg.listServerNames()).toEqual(["test-sdk"]);

    const init = (await reg.dispatch(
      { sessionId: "cw-1" },
      "test-sdk",
      {
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: { protocolVersion: "2025-11-25" },
      },
    )) as { result: { protocolVersion: string; serverInfo: { name: string } } };
    expect(init.result.protocolVersion).toBe("2025-11-25");
    expect(init.result.serverInfo.name).toBe("test-sdk");

    const notif = await reg.dispatch({ sessionId: "cw-1" }, "test-sdk", {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(notif).toEqual({ jsonrpc: "2.0", result: {}, id: 0 });

    const ping = await reg.dispatch({ sessionId: "cw-1" }, "test-sdk", {
      jsonrpc: "2.0",
      id: 1,
      method: "ping",
    });
    expect(ping).toEqual({ jsonrpc: "2.0", id: 1, result: {} });

    const list = (await reg.dispatch({ sessionId: "cw-1" }, "test-sdk", {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    })) as { result: { tools: Array<{ name: string }> } };
    expect(list.result.tools.map((t) => t.name)).toEqual(["echo", "boom"]);

    const callOk = (await reg.dispatch({ sessionId: "cw-1" }, "test-sdk", {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "echo", arguments: { text: "hi" } },
    })) as { result: { content: Array<{ text: string }> } };
    expect(callOk.result.content[0].text).toBe("cw-1:hi");

    const callErr = (await reg.dispatch({ sessionId: "cw-1" }, "test-sdk", {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "boom", arguments: {} },
    })) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(callErr.result.isError).toBe(true);
    expect(callErr.result.content[0].text).toContain("simulated failure");
  });

  it("supports present_files, request_cowork_directory, allow_cowork_file_delete, scheduled-tasks, skills, and external mcp_rpc proxy", async () => {
    const base = mkTemp();
    const dataDir = path.join(base, "data");
    const repoDir = path.join(base, "my-repo");
    const pickedDir = path.join(base, "picked-dir");
    const outsideFile = path.join(base, "secret.txt");
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(pickedDir, { recursive: true });
    fs.writeFileSync(outsideFile, "do not leak");

    const events: CoworkEvent[] = [];
    const agentSent: AgentWorkerInboundMessage[] = [];
    const mcpSent: McpWorkerInboundMessage[] = [];
    let agentListener: ((msg: AgentWorkerOutboundMessage) => void) | undefined;
    let mcpListener: ((msg: McpWorkerOutboundMessage) => void) | undefined;

    const opsDaemon = new OpsDaemonClient(dataDir);
    await opsDaemon.saveProfile({
      id: "ollama-local",
      name: "Ollama / vLLM（本地）",
      track: "api-key",
      provider: "ollama",
      protocol: "openai-chat",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5-coder:32b",
      authHeader: "none",
    });

    const vmClient = new VmClient({
      pipePath: "\\\\.\\pipe\\navis-nonexistent-sdk-mcp-pipe",
      bundleDir: path.join(base, "bundle"),
      stateFilePath: path.join(dataDir, "vm-state.json"),
    });
    const skillLoader = new SkillLoader({
      skillsDirs: [path.resolve(process.cwd(), "../../skills")],
      toggleStatePath: path.join(dataDir, "skills-state.json"),
    });

    const mgr = new CoworkManager({
      dataDir,
      opsDaemon,
      vmClient,
      skillLoader,
      selectFolder: async () => pickedDir,
      agentWorker: {
        postMessage: (m) => agentSent.push(m),
        onMessage: (h) => {
          agentListener = h;
        },
      },
      mcpWorker: {
        postMessage: (m) => {
          mcpSent.push(m);
          if (m.type === "start_server" || m.type === "reload_server") {
            queueMicrotask(() => {
              mcpListener?.({
                type: "server_status",
                serverId: m.serverId,
                status: "connected",
                toolCount: 1,
                tools: [{ name: "search_issues", description: "Search GitHub issues" }],
              });
            });
          } else if (m.type === "mcp_rpc") {
            queueMicrotask(() => {
              mcpListener?.({
                type: "mcp_rpc_response",
                rpcId: m.rpcId,
                response: {
                  jsonrpc: "2.0",
                  id: m.message.id,
                  result: { content: [{ type: "text", text: "proxied-github-ok" }] },
                },
              });
            });
          }
        },
        onMessage: (h) => {
          mcpListener = h;
        },
      },
      broadcastEvent: (ev) => events.push(ev),
    });

    try {
      // 1. listMcpServers MUST NEVER expose navis-builtin; reserved names cannot be shadowed
      expect(mgr.listMcpServers()).toEqual([]);
      expect(() =>
        mgr.addMcpServer({
          name: "cowork",
          transport: "stdio",
          command: "node",
        }),
      ).toThrow(/系统保留标识/);
      expect(() =>
        mgr.addMcpServer({
          name: "skills",
          transport: "stdio",
          command: "node",
        }),
      ).toThrow(/系统保留标识/);

      // 2. Add an external MCP server -> mcpWorker reports tools & mcp.status
      const extSrv = mgr.addMcpServer({
        name: "github",
        transport: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-github"],
        env: { GITHUB_PERSONAL_ACCESS_TOKEN: "ghp_secret" },
      });
      await new Promise((r) => setTimeout(r, 20));
      const listed = mgr.listMcpServers();
      expect(listed).toHaveLength(1);
      expect(listed[0].id).toBe(extSrv.id);
      expect(listed[0].status).toBe("connected");
      expect(listed[0].tools).toHaveLength(1);
      expect(events.some((e) => e.type === "mcp.status" && e.toolCount === 1)).toBe(true);

      // 3. Create session & send message -> agentWorker receives internalHostServers + externalMcpServers
      const session = await mgr.createSession({ title: "SDK MCP Test" });
      await mgr.sendMessage({ sessionId: session.id, text: "Run task" });

      const startMsg = agentSent.find((m) => m.type === "start_or_update_session");
      expect(startMsg).toBeDefined();
      if (startMsg?.type === "start_or_update_session") {
        expect(startMsg.mcpConfig.internalHostServers).toEqual([
          "cowork",
          "scheduled-tasks",
          "skills",
        ]);
        expect(startMsg.mcpConfig.externalMcpServers).toEqual(["github"]);
      }

      // 4. present_files promotes scratchpad file into outputs/ with non-empty presentedPaths & blocks escape
      const scratchFile = path.join(session.workspaceDir, "draft.md");
      fs.writeFileSync(scratchFile, "# Report\nDone.");
      const presentOk = (await mgr.handleSessionMcpMessage(session.id, "cowork", {
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: { name: "present_files", arguments: { filepaths: ["draft.md"] } },
      })) as { result: { isError?: boolean; content: Array<{ text: string }> } };
      expect(presentOk.result.isError).toBeUndefined();
      expect(fs.existsSync(path.join(session.workspaceDir, "outputs", "draft.md"))).toBe(true);
      expect(
        events.some(
          (e) =>
            e.type === "output.updated" &&
            Array.isArray(e.presentedPaths) &&
            e.presentedPaths.includes("draft.md"),
        ),
      ).toBe(true);

      const presentEscape = (await mgr.handleSessionMcpMessage(session.id, "cowork", {
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: { name: "present_files", arguments: { filepaths: [outsideFile] } },
      })) as { result: { isError?: boolean } };
      expect(presentEscape.result.isError).toBe(true);

      // 5. request_cowork_directory blocks C:\Windows, approves repoDir, and picks pickedDir when path omitted
      const blockedRes = (await mgr.handleSessionMcpMessage(session.id, "cowork", {
        jsonrpc: "2.0",
        id: 12,
        method: "tools/call",
        params: {
          name: "request_cowork_directory",
          arguments: {
            path: process.platform === "win32" ? "C:\\Windows" : "/etc",
          },
        },
      })) as { result: { isError?: boolean } };
      expect(blockedRes.result.isError).toBe(true);

      const denyHostRequest = async (name: string, target: string) => {
        const pending = mgr.handleSessionMcpMessage(session.id, "cowork", {
          jsonrpc: "2.0",
          id: 99,
          method: "tools/call",
          params: { name, arguments: { path: target } },
        });
        const [card] = mgr.listPendingApprovals().approvals;
        expect(card.toolName).toBe(`mcp__cowork__${name}`);
        const decision = {
          approvalId: card.id,
          decision: "deny" as const,
          reason: "operator denied",
        };
        expect(await mgr.decideApproval(decision)).toMatchObject({ ok: true });
        await expect(pending).resolves.toMatchObject({
          result: { content: [{ text: expect.stringContaining(decision.reason) }] },
        });
        expect(await mgr.decideApproval(decision)).toMatchObject({
          ok: false,
          code: "already_resolved",
        });
        expect(mgr.getSession(session.id)?.pendingApprovals).toBe(0);
        return card.id;
      };
      const deniedDirectory = await denyHostRequest("request_cowork_directory", repoDir);
      expect(mgr.getSession(session.id)?.mounts).toHaveLength(0);
      const dirPromise = mgr.handleSessionMcpMessage(session.id, "cowork", {
        jsonrpc: "2.0",
        id: 13,
        method: "tools/call",
        params: {
          name: "request_cowork_directory",
          arguments: { path: repoDir, mode: "rw", reason: "Read and edit repo" },
        },
      }) as Promise<{ result: { content: Array<{ text: string }> } }>;

      await new Promise((r) => setTimeout(r, 20));
      const pendingDir = mgr.listPendingApprovals().approvals.find(
        (a) => a.toolName === "mcp__cowork__request_cowork_directory",
      );
      expect(pendingDir).toBeDefined();
      await mgr.decideApproval({ approvalId: pendingDir!.id, decision: "allow" });
      const dirRes = await dirPromise;
      expect(dirRes.result.content[0].text).toContain('"mounted":true');
      expect(mgr.getSession(session.id)?.mounts).toHaveLength(1);
      expect(events.some((e) => e.type === "mounts.updated")).toBe(true);

      // Omitting path invokes native selectFolder directly
      const pickerRes = (await mgr.handleSessionMcpMessage(session.id, "cowork", {
        jsonrpc: "2.0",
        id: 14,
        method: "tools/call",
        params: { name: "request_cowork_directory", arguments: { mode: "ro" } },
      })) as { result: { content: Array<{ text: string }> } };
      expect(pickerRes.result.content[0].text).toContain('"mounted":true');
      expect(mgr.getSession(session.id)?.mounts).toHaveLength(2);

      // 6. allow_cowork_file_delete upgrades rw mount -> rwd on approval and notifies worker update_mounts
      const targetInRepo = path.join(JSON.parse(dirRes.result.content[0].text).hostPath, "old.txt");
      const deniedDelete = await denyHostRequest("allow_cowork_file_delete", targetInRepo);
      expect(mgr.getSession(session.id)?.mounts[0].mode).toBe("rw");
      const delPromise = mgr.handleSessionMcpMessage(session.id, "cowork", {
        jsonrpc: "2.0",
        id: 15,
        method: "tools/call",
        params: {
          name: "allow_cowork_file_delete",
          arguments: { path: targetInRepo, reason: "Remove obsolete file" },
        },
      }) as Promise<{ result: { content: Array<{ text: string }> } }>;

      await new Promise((r) => setTimeout(r, 20));
      const pendingRwd = mgr.listPendingApprovals().approvals.find(
        (a) => a.toolName === "mcp__cowork__allow_cowork_file_delete",
      );
      expect(pendingRwd).toBeDefined();
      expect(pendingRwd?.kind).toBe("upgrade_rwd");
      await mgr.decideApproval({
        approvalId: pendingRwd!.id,
        decision: "upgrade_rwd",
      });
      const delRes = await delPromise;
      expect(delRes.result.content[0].text).toContain('"mode":"rwd"');
      expect(mgr.getSession(session.id)?.mounts[0].mode).toBe("rwd");
      expect(mgr.getSession(session.id)?.pendingApprovals).toBe(0);
      expect(mgr.listPendingApprovals().approvals).toEqual([]);
      expect(events.filter((e) => e.type === "approval.resolved")).toMatchObject([
        { approvalId: deniedDirectory, outcome: "rejected", reason: "operator denied" },
        { approvalId: pendingDir!.id, outcome: "approved" },
        { approvalId: deniedDelete, outcome: "rejected", reason: "operator denied" },
        { approvalId: pendingRwd!.id, outcome: "approved" },
      ]);
      expect(
        agentSent.some(
          (m) => m.type === "update_mounts" && m.mounts[0]?.mode === "rwd",
        ),
      ).toBe(true);

      // 7. scheduled-tasks & external github server work over host_rpc_request("mcp_rpc")
      agentListener?.({
        type: "host_rpc_request",
        requestId: "agent-mcp-1",
        sessionId: session.id,
        method: "mcp_rpc",
        params: {
          serverName: "scheduled-tasks",
          message: {
            jsonrpc: "2.0",
            id: 20,
            method: "tools/call",
            params: {
              name: "create_scheduled_task",
              arguments: { name: "Nightly", cron: "0 2 * * *", prompt: "Check status" },
            },
          },
        },
      });
      await new Promise((r) => setTimeout(r, 20));
      const mcpReply1 = agentSent.find(
        (m) => m.type === "host_rpc_response" && m.requestId === "agent-mcp-1",
      );
      expect(mcpReply1).toBeDefined();
      const schedules = mgr.listSchedules();
      expect(schedules).toHaveLength(1);
      expect(schedules[0].profileId).toBe("ollama-local");
      expect(schedules[0].profileId).not.toBe("claude-subscription");

      agentListener?.({
        type: "host_rpc_request",
        requestId: "agent-mcp-2",
        sessionId: session.id,
        method: "mcp_rpc",
        params: {
          serverName: "github",
          message: {
            jsonrpc: "2.0",
            id: 21,
            method: "tools/call",
            params: { name: "search_issues", arguments: { q: "navis" } },
          },
        },
      });
      await new Promise((r) => setTimeout(r, 20));
      const mcpReply2 = agentSent.find(
        (m) => m.type === "host_rpc_response" && m.requestId === "agent-mcp-2",
      );
      expect(mcpReply2).toBeDefined();
      if (mcpReply2?.type === "host_rpc_response") {
        expect(JSON.stringify(mcpReply2.result)).toContain("proxied-github-ok");
      }

      // 8. Toggling external MCP pushes update_mcp_config hot-reload to live agentWorker sessions
      mgr.toggleMcpServer(extSrv.id, false);
      const hotReload = agentSent.find((m) => m.type === "update_mcp_config");
      expect(hotReload).toBeDefined();
      if (hotReload?.type === "update_mcp_config") {
        expect(hotReload.mcpConfig.internalHostServers).toEqual([
          "cowork",
          "scheduled-tasks",
          "skills",
        ]);
        expect(hotReload.mcpConfig.externalMcpServers).toEqual([]);
      }

      // Reload still works cleanly
      expect(mgr.reloadMcpServer(extSrv.id).status).toBe("starting");
      expect(mcpSent.some((m) => m.type === "reload_server")).toBe(true);

      // Closing a session while a host tool is waiting must settle its card.
      const closing = mgr.handleSessionMcpMessage(session.id, "cowork", {
        jsonrpc: "2.0",
        id: 22,
        method: "tools/call",
        params: {
          name: "request_cowork_directory",
          arguments: { path: pickedDir, mode: "rw" },
        },
      });
      const [pendingClose] = mgr.listPendingApprovals().approvals;
      expect(pendingClose).toBeDefined();
      await mgr.deleteSession(session.id);
      await expect(closing).resolves.toMatchObject({
        result: { content: [{ text: expect.stringContaining("会话已关闭") }] },
      });
      expect(events.filter(
        (e) => e.type === "approval.resolved" && e.approvalId === pendingClose.id,
      )).toMatchObject([{ outcome: "cancelled" }]);
    } finally {
      mgr.dispose();
      opsDaemon.stop();
      vmClient.dispose();
    }
  });

  it("exposes clean manifests, auto-allow tool names, and creates schedules without claude-subscription defaults", async () => {
    const createdPayloads: Array<Record<string, unknown>> = [];
    const internal = createCoworkInternalServers({
      getSession: () => null,
      addFolderMount: async () => {
        throw new Error("unused");
      },
      updateFolderMountMode: async () => {
        throw new Error("unused");
      },
      requestHostApproval: async () => ({ decision: "deny" }),
      onFilesPresented: () => undefined,
      listSchedules: () => [],
      createSchedule: (req) => {
        createdPayloads.push(req as unknown as Record<string, unknown>);
        return {
          id: "sch-1",
          name: req.name,
          cron: req.cron,
          prompt: req.prompt,
          profileId: req.profileId ?? "",
          readOnly: req.readOnly,
          enabled: true,
          lastStatus: "never",
          createdAt: new Date().toISOString(),
        };
      },
      toggleSchedule: () => {
        throw new Error("unused");
      },
      listSkills: () => [],
    });

    expect(internal.listServerNames()).toEqual([
      "cowork",
      "scheduled-tasks",
      "skills",
    ]);
    const manifests = internal.captureManifests();
    expect(manifests.cowork.toolsListResult.tools.map((t) => t.name)).toContain(
      "present_files",
    );
    expect(INTERNAL_AUTO_ALLOW_MCP_TOOLS).toContain("mcp__cowork__present_files");

    await internal.dispatch({ sessionId: "cw-none" }, "scheduled-tasks", {
      jsonrpc: "2.0",
      id: 99,
      method: "tools/call",
      params: {
        name: "create_scheduled_task",
        arguments: { name: "Check", cron: "0 * * * *", prompt: "Status" },
      },
    });
    expect(createdPayloads).toHaveLength(1);
    expect(createdPayloads[0].profileId).toBeUndefined();
    expect("harness" in createdPayloads[0]).toBe(false);
  });
});

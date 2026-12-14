import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { AuthStatus, CoworkEvent } from "@navis/ipc-contract";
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
import { ClaudeControlProtocol } from "../src/workers/protocol/claudeControlProtocol.js";
import type {
  CliWorkerInboundMessage,
  CliWorkerOutboundMessage,
  McpWorkerInboundMessage,
  McpWorkerOutboundMessage,
} from "../src/workers/workerMessages.js";

const tmpDirs: string[] = [];

function mkTemp(prefix = "navis-sdk-mcp-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function makeAuthStatus(claude = true): AuthStatus {
  return {
    claude: {
      installed: claude,
      authenticated: claude,
      loginCommand: "claude /login",
      note: claude ? "已登录" : "未登录",
    },
    codex: {
      installed: false,
      authenticated: false,
      loginCommand: "codex login",
      note: "未登录",
    },
    opsDaemonConnected: false,
  };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe("In-process SdkMcpHost & Cowork internal servers", () => {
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

  it("supports present_files, request_cowork_directory, allow_cowork_file_delete, scheduled-tasks, skills, and external proxy", async () => {
    const base = mkTemp();
    const dataDir = path.join(base, "data");
    const repoDir = path.join(base, "my-repo");
    const pickedDir = path.join(base, "picked-dir");
    const outsideFile = path.join(base, "secret.txt");
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(pickedDir, { recursive: true });
    fs.writeFileSync(outsideFile, "do not leak");

    const events: CoworkEvent[] = [];
    const cliSent: CliWorkerInboundMessage[] = [];
    const mcpSent: McpWorkerInboundMessage[] = [];
    let cliListener: ((msg: CliWorkerOutboundMessage) => void) | undefined;
    let mcpListener: ((msg: McpWorkerOutboundMessage) => void) | undefined;

    const opsDaemon = new OpsDaemonClient(dataDir);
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
      getAuthStatus: () => makeAuthStatus(true),
      selectFolder: async () => pickedDir,
      cliWorker: {
        postMessage: (m) => cliSent.push(m),
        onMessage: (h) => {
          cliListener = h;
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

      // 3. Create session & send message -> Claude starts with sdkMcpServers (NO temp mcpServers)
      const session = await mgr.createSession({ title: "SDK MCP Test" });
      await mgr.sendMessage({ sessionId: session.id, text: "Run task" });

      const startMsg = cliSent.find((m) => m.type === "start_session");
      expect(startMsg).toBeDefined();
      if (startMsg?.type === "start_session") {
        expect(startMsg.sdkMcpServers).toEqual([
          "cowork",
          "scheduled-tasks",
          "skills",
          "github",
        ]);
        expect(startMsg.mcpServers).toBeUndefined();
      }

      // 4. present_files promotes scratchpad file into outputs/ and blocks out-of-root files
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
            e.presentedPaths?.includes("draft.md"),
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

      // 6. allow_cowork_file_delete upgrades rw mount -> rwd on approval
      const targetInRepo = path.join(repoDir, "old.txt");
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

      // 7. scheduled-tasks & skills internal servers work over mcp_request worker bridge
      cliListener?.({
        type: "mcp_request",
        requestId: "cli-mcp-1",
        sessionId: session.id,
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
      });
      await new Promise((r) => setTimeout(r, 20));
      const mcpReply1 = cliSent.find(
        (m) => m.type === "mcp_response" && m.requestId === "cli-mcp-1",
      );
      expect(mcpReply1).toBeDefined();
      expect(mgr.listSchedules()).toHaveLength(1);

      cliListener?.({
        type: "mcp_request",
        requestId: "cli-mcp-2",
        sessionId: session.id,
        serverName: "github",
        message: {
          jsonrpc: "2.0",
          id: 21,
          method: "tools/call",
          params: { name: "search_issues", arguments: { q: "navis" } },
        },
      });
      await new Promise((r) => setTimeout(r, 20));
      const mcpReply2 = cliSent.find(
        (m) => m.type === "mcp_response" && m.requestId === "cli-mcp-2",
      );
      expect(mcpReply2).toBeDefined();
      if (mcpReply2?.type === "mcp_response") {
        expect(JSON.stringify(mcpReply2.response)).toContain("proxied-github-ok");
      }

      // 8. Toggling external MCP pushes mcp_set_servers hot-reload to live Claude sessions
      mgr.toggleMcpServer(extSrv.id, false);
      const hotReload = cliSent.find((m) => m.type === "mcp_set_servers");
      expect(hotReload).toBeDefined();
      if (hotReload?.type === "mcp_set_servers") {
        expect(Object.keys(hotReload.servers)).toEqual([
          "cowork",
          "scheduled-tasks",
          "skills",
        ]);
      }

      // Reload still works cleanly
      expect(mgr.reloadMcpServer(extSrv.id).status).toBe("starting");
      expect(mcpSent.some((m) => m.type === "reload_server")).toBe(true);
    } finally {
      mgr.dispose();
      opsDaemon.stop();
      vmClient.dispose();
    }
  });

  it("wires ClaudeControlProtocol sdkMcpServers, mcp_message requests/notifications, sendMcpSetServers, and autoAllowTools", async () => {
    const outbound: Array<Record<string, unknown>> = [];
    const events: CoworkEvent[] = [];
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
      createSchedule: () => {
        throw new Error("unused");
      },
      toggleSchedule: () => {
        throw new Error("unused");
      },
      listSkills: () => [],
    });

    const proto = new ClaudeControlProtocol("cw-proto-sdk", {
      writeLine: (line) => outbound.push(JSON.parse(line) as Record<string, unknown>),
      emitEvent: (ev) => events.push(ev),
      autoAllowTools: INTERNAL_AUTO_ALLOW_MCP_TOOLS,
      handleMcpMessage: (serverName, message) =>
        internal.dispatch({ sessionId: "cw-proto-sdk" }, serverName, message),
    });

    const initPromise = proto.sendInitialize({
      sdkMcpServers: internal.listServerNames(),
      sdkMcpServerManifests: internal.captureManifests(),
    });
    const initReq = outbound[0].request as {
      sdkMcpServers: string[];
      sdkMcpServerManifests: Record<string, unknown>;
    };
    expect(initReq.sdkMcpServers).toEqual(["cowork", "scheduled-tasks", "skills"]);
    expect(initReq.sdkMcpServerManifests.cowork).toBeDefined();

    proto.handleLine(
      JSON.stringify({
        type: "control_response",
        response: { subtype: "success", request_id: outbound[0].request_id, response: {} },
      }),
    );
    await initPromise;

    // CLI queries cowork tools/list via mcp_message
    proto.handleLine(
      JSON.stringify({
        type: "control_request",
        request_id: "cli-mcp-list",
        request: {
          subtype: "mcp_message",
          server_name: "cowork",
          message: { jsonrpc: "2.0", id: 1, method: "tools/list" },
        },
      }),
    );
    await new Promise((r) => setTimeout(r, 10));
    const listResp = outbound[outbound.length - 1] as {
      response: { response: { mcp_response: { result: { tools: Array<{ name: string }> } } } };
    };
    expect(
      listResp.response.response.mcp_response.result.tools.map((t) => t.name),
    ).toContain("present_files");

    // Notification returns immediate ack
    proto.handleLine(
      JSON.stringify({
        type: "control_request",
        request_id: "cli-mcp-notif",
        request: {
          subtype: "mcp_message",
          server_name: "cowork",
          message: { jsonrpc: "2.0", method: "notifications/initialized" },
        },
      }),
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(
      (outbound[outbound.length - 1] as { response: { request_id: string } }).response
        .request_id,
    ).toBe("cli-mcp-notif");

    // Auto-allowed internal tools do not emit duplicate approval cards
    proto.handleLine(
      JSON.stringify({
        type: "control_request",
        request_id: "cli-allow-present",
        request: {
          subtype: "can_use_tool",
          tool_name: "mcp__cowork__present_files",
          input: { filepaths: ["report.md"] },
        },
      }),
    );
    expect(events.some((e) => e.type === "approval.requested")).toBe(false);
    expect(
      (outbound[outbound.length - 1] as { response: { response: { behavior: string } } })
        .response.response.behavior,
    ).toBe("allow");

    // sendMcpSetServers emits subtype: "mcp_set_servers"
    const setPromise = proto.sendMcpSetServers({
      cowork: { type: "sdk", name: "cowork" },
    });
    const setReq = outbound[outbound.length - 1];
    expect((setReq.request as { subtype: string }).subtype).toBe("mcp_set_servers");
    proto.handleLine(
      JSON.stringify({
        type: "control_response",
        response: { subtype: "success", request_id: setReq.request_id, response: {} },
      }),
    );
    await expect(setPromise).resolves.toEqual({});
  });
});

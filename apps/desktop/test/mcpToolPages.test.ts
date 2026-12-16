import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listMcpToolPages } from "../src/workers/mcpToolPages";
import type { McpWorkerInboundMessage } from "../src/workers/workerMessages";

vi.mock("../src/main/nativeBridge", () => ({ getNativeBridge: () => ({}) }));
vi.mock("node:child_process", () => ({ spawn: vi.fn() }));

const request = {
  jsonrpc: "2.0",
  id: "caller",
  method: "tools/list",
  params: { filter: "read", _meta: { trace: "abc" } },
};
const tools = ["first", "second"].map((name) => ({
  name,
  inputSchema: { type: "object", properties: {} },
  annotations: { readOnlyHint: true },
}));

const originalPort = Object.getOwnPropertyDescriptor(process, "parentPort");
afterEach(() => {
  if (originalPort) Object.defineProperty(process, "parentPort", originalPort);
  else Reflect.deleteProperty(process, "parentPort");
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("external MCP tools/list pagination", () => {
  it.each(["stdio", "http"] as const)(
    "probes and forwards all %s pages with filters and complete descriptors",
    async (transport) => {
      const port = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
      Object.defineProperty(process, "parentPort", { configurable: true, value: port });
      const send = (data: McpWorkerInboundMessage) => port.emit("message", { data });
      const pages: Record<string, unknown>[] = [];
      function reply(msg: { id: number; method: string; params: Record<string, unknown> }) {
        const base = { jsonrpc: "2.0", id: msg.id };
        if (msg.method === "initialize") return { ...base, result: { capabilities: {} } };
        if (msg.method === "notifications/initialized") return;
        pages.push(msg.params);
        const result = msg.params.cursor === "page2"
          ? { tools: [tools[1]] }
          : { tools: [tools[0]], nextCursor: "page2" };
        return { ...base, result };
      }
      vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
        const response = reply(JSON.parse(String(options.body)));
        return response ? Response.json(response) : new Response(null, { status: 202 });
      });
      const child = Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        kill: vi.fn(),
      });
      child.stdin.on("data", (line) => {
        const response = reply(JSON.parse(String(line)));
        if (response) child.stdout.write(JSON.stringify(response) + "\n");
      });
      const { spawn } = await import("node:child_process");
      vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);
      await import("../src/workers/mcpRuntimeWorker");
      const serverId = "local-test";
      send({
        type: "start_server",
        transport,
        serverId,
        name: serverId,
        command: "test-only",
        url: "https://example.invalid/mcp",
      });
      await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ status: "connected", toolCount: 2 }),
      ));
      send({ type: "mcp_rpc", serverId, rpcId: "rpc-1", message: request });
      await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledWith({
        type: "mcp_rpc_response",
        rpcId: "rpc-1",
        response: { jsonrpc: "2.0", id: "caller", result: { tools } },
      }));
      expect(pages).toEqual([
        {}, { cursor: "page2" }, request.params, { ...request.params, cursor: "page2" },
      ]);
      send({ type: "stop_server", serverId });
    },
  );

  it("rejects a cursor cycle, including the caller's starting cursor", async () => {
    const call = vi.fn(async () => ({ result: { tools: [], nextCursor: "same" } }));
    await expect(listMcpToolPages({ ...request, params: { cursor: "same" } }, call))
      .rejects.toThrow(/repeated/);
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("returns a later JSON-RPC error without leaking partial discovery results", async () => {
    const error = { code: -32001, message: "not allowed" };
    const call = vi.fn()
      .mockResolvedValueOnce({ result: { tools, nextCursor: "page2" } })
      .mockResolvedValueOnce({ id: 9, jsonrpc: "2.0", error });
    await expect(listMcpToolPages(request, call))
      .resolves.toEqual({ jsonrpc: "2.0", id: request.id, error });
  });

  it("rejects a malformed response instead of announcing an empty catalog", async () => {
    await expect(listMcpToolPages(request, async () => ({ result: {} })))
      .rejects.toThrow(/tools array/);
  });
});

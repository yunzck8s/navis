import { EventEmitter } from "node:events";
import { expect, it, vi, beforeEach } from "vitest";
import { searchExa } from "../src/main/managedSearch.js";
import { request } from "node:https";
import { resolve4 } from "node:dns/promises";

vi.mock("node:dns/promises", () => ({ resolve4: vi.fn() }));
vi.mock("node:https", () => ({ request: vi.fn() }));
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(resolve4).mockResolvedValue(["1.1.1.1"] as never);
});
function reply(statusCode: number, mime: string, content: string) {
  const req = Object.assign(new EventEmitter(), { end: vi.fn(), destroy: vi.fn() });
  const response = Object.assign(new EventEmitter(), {
    statusCode,
    headers: { "content-type": mime, location: "https://example.org" },
    complete: true,
    destroy: vi.fn(),
  });
  vi.mocked(request).mockImplementationOnce(((
    _options: unknown,
    cb: (res: typeof response) => void,
  ) => {
    req.end.mockImplementation(() => {
      cb(response);
      response.emit("data", Buffer.from(content));
      response.emit("end");
    });
    return req;
  }) as unknown as typeof request);
  return { req, response };
}
it("sends only the one approved query to the pinned TLS destination", async () => {
  const { req } = reply(200, "text/event-stream; charset=utf-8", "ok");
  const signal = new AbortController().signal;
  await expect(searchExa("public info", signal)).resolves.toBe("ok");
  expect(resolve4).toHaveBeenCalledWith("mcp.exa.ai");
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({
      hostname: "1.1.1.1",
      port: 443,
      servername: "mcp.exa.ai",
      method: "POST",
      agent: false,
      path: "/mcp?tools=web_search_exa",
      signal,
      rejectUnauthorized: true,
      ca: expect.any(Array),
      checkServerIdentity: expect.any(Function),
    }),
    expect.any(Function),
  );
  const options = vi.mocked(request).mock.calls[0][0] as unknown as { headers: Record<string, string> };
  expect(Object.keys(options.headers).sort()).toEqual([
    "Accept",
    "Content-Length",
    "Content-Type",
    "Host",
    "x-exa-source",
  ]);
  expect(JSON.parse(req.end.mock.calls[0][0])).toEqual({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "web_search_exa",
      arguments: { query: "public info", numResults: 5 },
    },
  });
});
it("rejects redirects, unexpected media, errors and oversized streams without follow-up requests", async () => {
  for (const [status, mime, body] of [
    [301, "application/json", ""],
    [307, "application/json", ""],
    [503, "application/json", ""],
    [200, "text/html", ""],
    [200, "application/json", "x".repeat(524289)],
  ] as const) {
    const { response } = reply(status, mime, body);
    await expect(searchExa("public", new AbortController().signal)).rejects.toThrow();
    expect(response.destroy).toHaveBeenCalledOnce();
  }
  expect(request).toHaveBeenCalledTimes(5);
});
it("cancels during resolution without opening a connection or falling back", async () => {
  const controller = new AbortController();
  const pending = searchExa("ignored", controller.signal);
  controller.abort();
  await expect(pending).rejects.toThrow();
  vi.mocked(resolve4).mockResolvedValueOnce(["127.0.0.1"] as never);
  await expect(searchExa("ignored", new AbortController().signal)).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});

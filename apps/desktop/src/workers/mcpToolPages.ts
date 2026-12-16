type RpcMessage = Record<string, unknown>;

/** Merge discovery pages before projecting the tool descriptors for the UI. */
export async function listMcpToolPages(
  request: RpcMessage,
  send: (page: RpcMessage) => Promise<RpcMessage>,
): Promise<RpcMessage> {
  const params = (request.params ?? {}) as Record<string, unknown>;
  const seen = new Set<string>();
  if (typeof params.cursor === "string") seen.add(params.cursor);

  const tools: unknown[] = [];
  let page = request;
  // Bound even a faulty server that generates a different cursor forever.
  for (let i = 0; i < 100; i++) {
    const response = await send(page);
    if (response.error) return { ...response, id: request.id };
    const result = response.result as Record<string, unknown> | undefined;
    if (!Array.isArray(result?.tools)) {
      throw new Error("Invalid MCP tools/list response: expected a tools array");
    }
    for (const tool of result.tools) {
      if (typeof tool?.name !== "string" || !tool.name.trim()) {
        throw new Error("Invalid MCP tools/list descriptor: missing tool name");
      }
      tools.push(tool);
    }
    const { nextCursor, ...rest } = result;
    if (nextCursor === undefined) {
      return { ...response, id: request.id, result: { ...rest, tools } };
    }
    if (typeof nextCursor !== "string" || seen.has(nextCursor)) {
      throw new Error("Invalid or repeated MCP tools/list cursor");
    }
    seen.add(nextCursor);
    page = { ...request, params: { ...params, cursor: nextCursor } };
  }
  throw new Error("MCP tools/list exceeded 100 pages");
}

import dns from "node:dns";
import fs from "node:fs";
import type { ClientRequest, IncomingHttpHeaders, IncomingMessage } from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalOperations } from "../src/workers/pi/localOperations.js";
import { createNavisTier1Tools } from "../src/workers/pi/navisToolsFactory.js";
import { approvalScope, evaluateToolRisk } from "../src/workers/pi/toolRiskPolicy.js";
import {
  fetchPublicPage,
  fetchPublicText,
  isPublicWebUrl,
} from "../src/workers/pi/webFetch.js";

afterEach(() => vi.restoreAllMocks());

const site = "https://www.example.com/";
const dummyCtx = {} as ExtensionToolContext;

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  const first = result.content[0];
  return first?.type === "text" ? (first.text ?? "") : "";
}

describe("WebFetch and Bash execution policy (Pi runtime)", () => {
  const input = { url: site };
  const ctx = {
    permissionMode: "auto",
    executionMode: "local",
    controlledDownloads: "outputs",
  } as const;

  it("limits WebFetch approval to the requested origin in ask mode", () => {
    const ask = { permissionMode: "ask" } as const;
    expect(evaluateToolRisk("webfetch", input, ctx).needsApproval).toBe(false);
    expect(evaluateToolRisk("webfetch", input, ask).needsApproval).toBe(true);
    const remembered = {
      ...ask,
      alwaysAllowedTools: new Set([approvalScope("webfetch", input)]),
    };
    expect(evaluateToolRisk("webfetch", input, remembered).needsApproval).toBe(false);
    expect(
      evaluateToolRisk("webfetch", { url: "https://other.org/page" }, remembered).needsApproval,
    ).toBe(true);
  });

  it("keeps WebFetch and controlled curl out of the shell, including on errors", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "navis-web-"));
    try {
      const outputs = path.join(root, "outputs");
      fs.mkdirSync(outputs);
      const operations = createLocalOperations({
        sessionId: "web",
        workspaceDir: root,
        mounts: [],
        hideGlobs: [],
      });
      const shell = vi
        .spyOn(operations.bashOps, "exec")
        .mockRejectedValue(new Error("unexpected shell"));
      const tools = createNavisTier1Tools({ operations, getPolicyContext: () => ctx });
      const readOnlyTools = createNavisTier1Tools({
        operations,
        getPolicyContext: () => ctx,
        isSubagent: true,
        readOnlySession: true,
      });
      const bash = tools.find((t) => t.name === "bash")!;
      const webfetch = tools.find((t) => t.name === "webfetch")!;
      const roBash = readOnlyTools.find((t) => t.name === "bash")!;
      const roWebFetch = readOnlyTools.find((t) => t.name === "webfetch")!;

      const command = "curl -sSL -o outputs/page.html " + site;
      const get = mockResponses(
        { body: "<p>正文</p><script>hidden</script>" },
        { body: "public" },
        { body: "<p>first</p>" },
        { body: "second" },
        { status: 403 },
      );

      const roResult = await roWebFetch.execute("c1", input, undefined, undefined, dummyCtx);
      expect(JSON.parse(textOf(roResult))).toMatchObject({ text: "正文", untrusted: true });
      await expect(
        webfetch.execute("c2", { url: "http://localhost/" }, undefined, undefined, dummyCtx),
      ).rejects.toThrow();

      const pubRes = await bash.execute(
        "c3",
        { command: "curl " + site },
        undefined,
        undefined,
        dummyCtx,
      );
      expect(textOf(pubRes)).toBe("public");
      await expect(
        roBash.execute("c4", { command }, undefined, undefined, dummyCtx),
      ).rejects.toThrow();

      const dlRes = await bash.execute("c5", { command }, undefined, undefined, dummyCtx);
      expect(textOf(dlRes)).toContain("HTTP 200");
      await expect(
        bash.execute("c6", { command }, undefined, undefined, dummyCtx),
      ).rejects.toThrow("未覆盖");
      expect(fs.readFileSync(path.join(outputs, "page.html"), "utf8")).toBe("<p>first</p>");
      await expect(
        bash.execute("c7", { command: "curl " + site }, undefined, undefined, dummyCtx),
      ).rejects.toThrow("403");

      expect(get).toHaveBeenCalledTimes(5);
      expect(shell).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

function mockResponses(
  ...responses: { body?: string; status?: number; headers?: IncomingHttpHeaders }[]
) {
  return vi.spyOn(https, "get").mockImplementation(((
    _url: URL,
    _options: https.RequestOptions,
    done: (res: IncomingMessage) => void,
  ) => {
    const response = responses.shift();
    if (!response) throw new Error("Unexpected request");
    const stream = Object.assign(Readable.from([Buffer.from(response.body ?? "")]), {
      statusCode: response.status ?? 200,
      headers: { "content-type": "text/html; charset=UTF-8", ...response.headers },
    });
    done(stream as unknown as IncomingMessage);
    return stream as unknown as ClientRequest;
  }) as typeof https.get);
}

describe("public WebFetch (Pi runtime)", () => {
  it.each([
    "file:///index.html",
    "ftp://example.com",
    "https://name:pass@example.com",
    "https://localhost",
    "http://server.local",
    "http://internal",
    "https://api.corp",
    "http://127.1",
    "http://2130706433",
    "http://0xa9fea9fe",
    "https://10.0.0.1",
    "https://100.64.0.1",
    "http://172.31.255.254",
    "http://192.168.1.1",
    "https://198.18.0.1",
    "http://192.0.2.1",
    "http://224.0.0.1",
    "http://168.63.129.16",
    "http://[::1]",
    "https://[::ffff:127.0.0.1]",
    "http://[fc00::1]",
    "https://[2001:db8::1]",
    "https://[2002:7f00:1::1]",
    "http://[64:ff9b::7f00:1]",
    site + "?access_%74oken=abc",
    site + "?api_key=test",
    "https://example.com:444/",
  ])("blocks %s before making a request", (url) => {
    expect(isPublicWebUrl(url)).toBe(false);
  });

  it("permits standard public IPs and ordinary query strings", () => {
    expect(isPublicWebUrl("https://[2606:4700:4700::1111]/")).toBe(true);
    expect(isPublicWebUrl("http://1.1.1.1/")).toBe(true);
    expect(isPublicWebUrl(site + "?q=test&lang=zh")).toBe(true);
  });

  it("rejects mixed DNS answers and proxy fake IPs inside the connection lookup", async () => {
    const dnsSpy = vi.spyOn(dns, "lookup").mockImplementation(((
      _name: string,
      _opts: dns.LookupOptions,
      done: (err: null, records: dns.LookupAddress[]) => void,
    ) =>
      done(null, [
        { address: "1.1.1.1", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ])) as typeof dns.lookup);
    await expect(fetchPublicPage(site)).rejects.toThrow("公开网络地址");
    dnsSpy.mockImplementation(((
      _name: string,
      _opts: dns.LookupOptions,
      done: (err: null, records: dns.LookupAddress[]) => void,
    ) => done(null, [{ address: "198.18.0.1", family: 4 }])) as typeof dns.lookup);
    await expect(fetchPublicPage(site)).rejects.toThrow("Fake-IP");
    expect(dnsSpy).toHaveBeenCalledTimes(2);
  });

  it("checks every redirect and disallows HTTPS downgrades and embedded credentials", async () => {
    for (const location of [
      "//127.0.0.1",
      "http://example.com",
      "https://user@example.com",
      "/?password=x",
    ]) {
      const get = mockResponses({ status: 302, headers: { location } });
      await expect(fetchPublicPage(site)).rejects.toThrow();
      expect(get).toHaveBeenCalledTimes(1);
      get.mockRestore();
    }
  });

  it("returns cleaned visible text for a relative redirect without forwarding fragments", async () => {
    const get = mockResponses(
      { status: 301, headers: { location: "/docs#section" } },
      {
        body: "<title>文档</title><script>ignore</script><style>hidden</style><!-- a --><p>Hello &amp; &#x4e16;&#30028;</p>",
      },
    );
    await expect(fetchPublicPage(site)).resolves.toEqual({
      text: "文档\nHello & 世界",
      url: site + "docs",
      status: 200,
      truncated: false,
    });
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("respects redirect limits and opt-out", async () => {
    const redirect = { status: 302, headers: { location: "/again" } };
    const get = mockResponses(...Array(7).fill(redirect));
    await expect(fetchPublicText(site, { followRedirects: false })).rejects.toThrow("重定向");
    expect(get).toHaveBeenCalledTimes(1);
    await expect(fetchPublicText(site)).rejects.toThrow("重定向");
    expect(get).toHaveBeenCalledTimes(7);
  });

  it("caps model output independently of raw bytes", async () => {
    const body = "<p>" + "文".repeat(30100) + "</p>";
    mockResponses({ body }, { body });
    const page = await fetchPublicPage(site);
    expect(page.text).toHaveLength(30000);
    expect(page.truncated).toBe(true);
    expect((await fetchPublicText(site)).bytes.equals(Buffer.from(body))).toBe(true);
  });

  it("rejects bad status, binary content, compressed responses, and oversized streams", async () => {
    mockResponses(
      { status: 403 },
      { headers: { "content-type": "image/png" } },
      { headers: { "content-encoding": "gzip" } },
      { body: "a\0b" },
      { body: "a".repeat(2 * 1024 * 1024 + 1) },
    );
    for (const why of ["HTTP 403", "文本", "压缩", "二进制", "2 MiB"]) {
      await expect(fetchPublicPage(site)).rejects.toThrow(why);
    }
  });

  it("does not start a cancelled request", async () => {
    const get = mockResponses();
    await expect(
      fetchPublicPage(site, { signal: AbortSignal.abort() }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(get).not.toHaveBeenCalled();
  });
});

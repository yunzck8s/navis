import dns from "node:dns";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http, { type ClientRequest, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import tls from "node:tls";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalOperations } from "../src/workers/pi/localOperations.js";
import { createNavisTier1Tools } from "../src/workers/pi/navisToolsFactory.js";
import { approvalScope, evaluateToolRisk } from "../src/workers/pi/toolRiskPolicy.js";
import {
  type DohQueryFn,
  type DohResolverEndpoint,
  fetchPublicPage,
  fetchPublicText,
  isPublicWebUrl,
  resolvePublicViaDoH,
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

  it("rejects mixed DNS answers and routes pure Fake-IP through DoH fail-closed", async () => {
    const dohCalls: string[] = [];
    const failingDoh: DohQueryFn = async (resolver, host, family) => {
      dohCalls.push(`${resolver.ip}:${host}:${family}`);
      throw new Error("unexpected");
    };
    const dnsSpy = vi.spyOn(dns, "lookup").mockImplementation(((
      _name: string,
      _opts: dns.LookupOptions,
      done: (err: null, records: dns.LookupAddress[]) => void,
    ) =>
      done(null, [
        { address: "1.1.1.1", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ])) as typeof dns.lookup);
    await expect(fetchPublicPage(site, { dohQuery: failingDoh })).rejects.toThrow("公开网络地址");
    expect(dohCalls).toHaveLength(0);

    dnsSpy.mockImplementation(((
      _name: string,
      _opts: dns.LookupOptions,
      done: (err: null, records: dns.LookupAddress[]) => void,
    ) => done(null, [{ address: "198.18.0.1", family: 4 }])) as typeof dns.lookup);
    const transientDohSpy = vi
      .spyOn(https, "request")
      .mockImplementation(((_opts: https.RequestOptions) => {
        const req = new EventEmitter() as ClientRequest;
        req.end = (() => {
          queueMicrotask(() => req.emit("error", new Error("ECONNRESET")));
          return req;
        }) as ClientRequest["end"];
        req.destroy = (() => req) as ClientRequest["destroy"];
        return req;
      }) as typeof https.request);
    await expect(fetchPublicPage(site)).rejects.toThrow("Fake-IP");
    expect(transientDohSpy).toHaveBeenCalledTimes(2);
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

interface MockDohHttpReply {
  statusCode?: number;
  headers?: IncomingHttpHeaders;
  body?: Buffer | string;
  complete?: boolean;
  error?: Error;
  hang?: boolean;
}

function mockDnsLookupRecords(records: dns.LookupAddress[]) {
  return vi.spyOn(dns, "lookup").mockImplementation(((
    _name: string,
    _opts: dns.LookupOptions,
    done: (err: null, result: dns.LookupAddress[]) => void,
  ) => {
    done(null, records);
  }) as typeof dns.lookup);
}

function invokeLookup(
  lookup: NonNullable<https.RequestOptions["lookup"]>,
  host: string,
  all: boolean,
): Promise<dns.LookupAddress[] | { address: string; family: number }> {
  return new Promise((resolve, reject) => {
    lookup(
      host,
      { all },
      (
        err: NodeJS.ErrnoException | null,
        address: string | dns.LookupAddress[],
        family?: number,
      ) => {
        if (err) {
          reject(err);
          return;
        }
        if (Array.isArray(address)) {
          resolve(address);
          return;
        }
        resolve({ address, family: family ?? 0 });
      },
    );
  });
}

function mockDohHttpsRequests(replies: MockDohHttpReply[]) {
  const captured: https.RequestOptions[] = [];
  const spy = vi.spyOn(https, "request").mockImplementation(((
    options: https.RequestOptions,
    callback?: (res: IncomingMessage) => void,
  ) => {
    captured.push(options);
    const reply = replies.shift();
    if (!reply) {
      throw new Error(`Unexpected https.request to ${String(options.host)}${String(options.path)}`);
    }
    const req = new EventEmitter() as ClientRequest;
    const reqSignal = options.signal;
    const onAbort = () => {
      req.emit("error", reqSignal?.reason ?? new DOMException("aborted", "AbortError"));
    };
    if (reqSignal) {
      if (reqSignal.aborted) {
        queueMicrotask(onAbort);
      } else {
        reqSignal.addEventListener("abort", onAbort, { once: true });
      }
    }
    req.destroy = (() => {
      reqSignal?.removeEventListener("abort", onAbort);
      return req;
    }) as ClientRequest["destroy"];
    req.end = (() => {
      if (reply.hang) return req;
      queueMicrotask(() => {
        if (reqSignal?.aborted) return;
        if (reply.error) {
          req.emit("error", reply.error);
          return;
        }
        const buf =
          reply.body === undefined
            ? Buffer.alloc(0)
            : Buffer.isBuffer(reply.body)
              ? reply.body
              : Buffer.from(reply.body);
        const res = Object.assign(new EventEmitter(), {
          statusCode: reply.statusCode ?? 200,
          complete: reply.complete ?? true,
          headers: {
            "content-type": "application/dns-json",
            ...reply.headers,
          },
          destroy: vi.fn(),
        }) as unknown as IncomingMessage;
        callback?.(res);
        queueMicrotask(() => {
          if (buf.length > 0) {
            res.emit("data", buf);
          }
          res.emit("end");
          reqSignal?.removeEventListener("abort", onAbort);
        });
      });
      return req;
    }) as ClientRequest["end"];
    return req;
  }) as typeof https.request);
  return { spy, captured };
}

function dnsJson(status: number, answers: Array<{ type: number; data: unknown }> = []) {
  return { Status: status, Answer: answers };
}

describe("WebFetch Fake-IP Scheme A compatibility", () => {
  it("never calls DoH for normal public DNS answers", async () => {
    mockDnsLookupRecords([{ address: "93.184.216.34", family: 4 }]);
    const dohQuery = vi.fn<DohQueryFn>().mockRejectedValue(new Error("must not be called"));
    let lookupResult: unknown;
    vi.spyOn(https, "get").mockImplementation(((
      _url: URL,
      options: https.RequestOptions,
      done: (res: IncomingMessage) => void,
    ) => {
      void invokeLookup(options.lookup!, "www.example.com", false).then((r) => {
        lookupResult = r;
        const stream = Object.assign(Readable.from([Buffer.from("<p>direct ok</p>")]), {
          statusCode: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
        done(stream as unknown as IncomingMessage);
      });
      return new EventEmitter() as ClientRequest;
    }) as typeof https.get);

    const page = await fetchPublicPage(site, { dohQuery });
    expect(page.text).toBe("direct ok");
    expect(lookupResult).toEqual({ address: "93.184.216.34", family: 4 });
    expect(dohQuery).not.toHaveBeenCalled();
  });

  it.each([
    [
      { address: "1.1.1.1", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ],
    [
      { address: "198.18.0.1", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ],
    [
      { address: "198.18.0.1", family: 4 },
      { address: "93.184.216.34", family: 4 },
    ],
    [{ address: "fc00::1", family: 6 }],
  ])("rejects non-Fake-IP private/mixed/ULA records without calling DoH: %j", async (...records) => {
    mockDnsLookupRecords(records);
    const dohQuery = vi.fn<DohQueryFn>();
    vi.spyOn(https, "get").mockImplementation(((
      _url: URL,
      options: https.RequestOptions,
    ) => {
      const req = new EventEmitter() as ClientRequest;
      void invokeLookup(options.lookup!, "www.example.com", false).catch((err) => {
        req.emit("error", err);
      });
      return req;
    }) as typeof https.get);

    await expect(fetchPublicPage(site, { dohQuery })).rejects.toThrow("公开网络地址");
    expect(dohQuery).not.toHaveBeenCalled();
  });

  it("pre-rejects literal Fake-IP URLs with 0 DNS and 0 DoH calls", async () => {
    const dnsSpy = vi.spyOn(dns, "lookup");
    const dohQuery = vi.fn<DohQueryFn>();
    await expect(
      fetchPublicPage("https://198.18.0.1/", { dohQuery }),
    ).rejects.toThrow("仅支持不含凭据的公开");
    expect(dnsSpy).not.toHaveBeenCalled();
    expect(dohQuery).not.toHaveBeenCalled();
  });

  it("pins Fake-IP HTTPS and HTTP requests to DoH-verified public IP and keeps target HTTPS ca policy", async () => {
    mockDnsLookupRecords([{ address: "198.18.5.15", family: 4 }]);
    const dohQuery = vi.fn<DohQueryFn>(async () =>
      dnsJson(0, [{ type: 1, data: "93.184.216.34" }]),
    );

    let httpsOptions: https.RequestOptions | undefined;
    let httpsAllResult: unknown;
    let httpsSingleResult: unknown;
    vi.spyOn(https, "get").mockImplementation(((
      _url: URL,
      options: https.RequestOptions,
      done: (res: IncomingMessage) => void,
    ) => {
      httpsOptions = options;
      const req = new EventEmitter() as ClientRequest;
      void (async () => {
        httpsAllResult = await invokeLookup(options.lookup!, "www.example.com", true);
        httpsSingleResult = await invokeLookup(options.lookup!, "www.example.com", false);
        const stream = Object.assign(Readable.from([Buffer.from("<p>https pinned</p>")]), {
          statusCode: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
        done(stream as unknown as IncomingMessage);
      })().catch((err) => req.emit("error", err));
      return req;
    }) as typeof https.get);

    const httpsPage = await fetchPublicPage("https://www.example.com/", { dohQuery });
    expect(httpsPage.text).toBe("https pinned");
    expect(httpsOptions?.ca).toBeUndefined();
    expect(httpsOptions?.agent).toBe(false);
    expect(httpsAllResult).toEqual([{ address: "93.184.216.34", family: 4 }]);
    expect(httpsSingleResult).toEqual({ address: "93.184.216.34", family: 4 });

    let httpSingleResult: unknown;
    vi.spyOn(http, "get").mockImplementation(((
      _url: URL,
      options: http.RequestOptions,
      done: (res: IncomingMessage) => void,
    ) => {
      const req = new EventEmitter() as ClientRequest;
      void invokeLookup(options.lookup!, "www.example.com", false).then((res) => {
        httpSingleResult = res;
        const stream = Object.assign(Readable.from([Buffer.from("<p>http pinned</p>")]), {
          statusCode: 200,
          headers: { "content-type": "text/html; charset=utf-8" },
        });
        done(stream as unknown as IncomingMessage);
      }, (err) => req.emit("error", err));
      return req;
    }) as typeof http.get);

    const httpPage = await fetchPublicPage("http://www.example.com/", { dohQuery });
    expect(httpPage.text).toBe("http pinned");
    expect(httpSingleResult).toEqual({ address: "93.184.216.34", family: 4 });
  });

  it("validates ALL Answer records before deduplicating and truncating to 8", async () => {
    const ninePublic = Array.from({ length: 9 }, (_, i) => ({
      type: 1,
      data: `93.184.216.${i + 1}`,
    }));

    // 10th record is loopback (beyond cap 8) -> immediate reject, no failover
    const resolversLoopback: string[] = [];
    await expect(
      resolvePublicViaDoH(
        "www.example.com",
        new AbortController().signal,
        async (resolver) => {
          resolversLoopback.push(resolver.ip);
          return dnsJson(0, [...ninePublic, { type: 1, data: "127.0.0.1" }]);
        },
      ),
    ).rejects.toThrow("无法解析为公开网络地址");
    expect(resolversLoopback).toEqual(["1.1.1.1"]);

    // 10th record is Fake-IP -> immediate reject, no failover
    const resolversFakeIp: string[] = [];
    await expect(
      resolvePublicViaDoH(
        "www.example.com",
        new AbortController().signal,
        async (resolver) => {
          resolversFakeIp.push(resolver.ip);
          return dnsJson(0, [...ninePublic, { type: 1, data: "198.18.0.2" }]);
        },
      ),
    ).rejects.toThrow("无法解析为公开网络地址");
    expect(resolversFakeIp).toEqual(["1.1.1.1"]);

    // type=A answer carrying an extra private type=28 IPv6 record -> immediate reject, no failover
    const resolversMixedType: string[] = [];
    await expect(
      resolvePublicViaDoH(
        "www.example.com",
        new AbortController().signal,
        async (resolver) => {
          resolversMixedType.push(resolver.ip);
          return dnsJson(0, [
            { type: 1, data: "93.184.216.34" },
            { type: 28, data: "::1" },
          ]);
        },
      ),
    ).rejects.toThrow("无法解析为公开网络地址");
    expect(resolversMixedType).toEqual(["1.1.1.1"]);

    // 10 valid public records with duplicate -> validates all, deduplicates, caps at 8
    const result = await resolvePublicViaDoH(
      "www.example.com",
      new AbortController().signal,
      async () =>
        dnsJson(0, [
          { type: 1, data: "93.184.216.1" },
          ...ninePublic,
          { type: 1, data: "93.184.216.10" },
        ]),
    );
    expect(result).toHaveLength(8);
    expect(result.map((r) => r.address)).toEqual(
      Array.from({ length: 8 }, (_, i) => `93.184.216.${i + 1}`),
    );
  });

  it.each([
    ["NXDOMAIN (Status 3)", dnsJson(3)],
    ["FORMERR (Status 1)", dnsJson(1)],
    ["NOTIMP (Status 4)", dnsJson(4)],
    ["Unknown non-zero RCODE (Status 9)", dnsJson(9)],
    ["Authoritative NODATA", dnsJson(0, [])],
    ["Loopback 127.0.0.1", dnsJson(0, [{ type: 1, data: "127.0.0.1" }])],
    ["Private 192.168.50.1", dnsJson(0, [{ type: 1, data: "192.168.50.1" }])],
    ["Metadata 169.254.169.254", dnsJson(0, [{ type: 1, data: "169.254.169.254" }])],
    ["Fake-IP 198.18.0.2", dnsJson(0, [{ type: 1, data: "198.18.0.2" }])],
  ])("immediately rejects without failover on %s", async (_label, payload) => {
    const calledResolvers: string[] = [];
    await expect(
      resolvePublicViaDoH(
        "www.example.com",
        new AbortController().signal,
        async (resolver) => {
          calledResolvers.push(resolver.ip);
          return payload;
        },
      ),
    ).rejects.toThrow("无法解析为公开网络地址");
    expect(new Set(calledResolvers)).toEqual(new Set(["1.1.1.1"]));
  });

  it("fails over from 1.1.1.1 to 8.8.8.8 on SERVFAIL, REFUSED, and A-empty + AAAA transient error", async () => {
    for (const status of [2, 5]) {
      const calls: string[] = [];
      const res = await resolvePublicViaDoH(
        "www.example.com",
        new AbortController().signal,
        async (resolver) => {
          calls.push(resolver.ip);
          if (resolver.ip === "1.1.1.1") return dnsJson(status);
          return dnsJson(0, [{ type: 1, data: "93.184.216.34" }]);
        },
      );
      expect(res).toEqual([{ address: "93.184.216.34", family: 4 }]);
      expect(calls).toEqual(["1.1.1.1", "8.8.8.8"]);
    }

    // A empty + AAAA SERVFAIL on 1.1.1.1 -> failover to 8.8.8.8 succeeds
    const seq: string[] = [];
    const res = await resolvePublicViaDoH(
      "www.example.com",
      new AbortController().signal,
      async (resolver, _host, family) => {
        seq.push(`${resolver.ip}:${family}`);
        if (resolver.ip === "1.1.1.1") {
          return family === 4 ? dnsJson(0, []) : dnsJson(2);
        }
        return dnsJson(0, [{ type: 1, data: "93.184.216.34" }]);
      },
    );
    expect(res).toEqual([{ address: "93.184.216.34", family: 4 }]);
    expect(seq).toEqual(["1.1.1.1:4", "1.1.1.1:6", "8.8.8.8:4"]);
  });

  it.each([
    ["HTTP 502", { statusCode: 502 }],
    ["HTTP 429", { statusCode: 429 }],
    ["HTTP 302 redirect", { statusCode: 302, headers: { location: "https://8.8.8.8/" } }],
    ["Wrong Content-Type", { headers: { "content-type": "text/html" }, body: "{}" }],
    ["Content-Length > 16 KiB", { headers: { "content-length": String(16 * 1024 + 1) }, body: "{}" }],
    ["Stream > 16 KiB", { body: Buffer.alloc(16 * 1024 + 1, 0x20) }],
    ["Truncated stream", { complete: false, body: JSON.stringify(dnsJson(0, [{ type: 1, data: "93.184.216.34" }])) }],
    ["Invalid UTF-8", { body: Buffer.from([0xff, 0xfe]) }],
    ["Malformed JSON", { body: "{not-json" }],
    ["Socket error", { error: new Error("ECONNRESET") }],
    ["Non-object JSON", { body: "[]" }],
    ["Non-integer Status", { body: JSON.stringify({ Status: "0" }) }],
  ])("fails over on transient HTTP/transport fault: %s", async (_label, badReply) => {
    const { captured } = mockDohHttpsRequests([
      badReply,
      { body: JSON.stringify(dnsJson(0, [{ type: 1, data: "93.184.216.34" }])) },
    ]);
    const result = await resolvePublicViaDoH("www.example.com", new AbortController().signal);
    expect(result).toEqual([{ address: "93.184.216.34", family: 4 }]);
    expect(captured.map((o) => o.host)).toEqual(["1.1.1.1", "8.8.8.8"]);
  });

  it(
    "fails over on per-resolver timeout without aborting the outer request",
    async () => {
      const { captured } = mockDohHttpsRequests([
        { hang: true },
        { body: JSON.stringify(dnsJson(0, [{ type: 1, data: "93.184.216.34" }])) },
      ]);
      await expect(
        resolvePublicViaDoH("www.example.com", new AbortController().signal),
      ).resolves.toEqual([{ address: "93.184.216.34", family: 4 }]);
      expect(captured.map((o) => o.host)).toEqual(["1.1.1.1", "8.8.8.8"]);
    },
    10_000,
  );

  it("fails closed without failover when caller AbortSignal aborts mid-DoH", async () => {
    const controller = new AbortController();
    const { captured } = mockDohHttpsRequests([{ hang: true }]);
    const promise = resolvePublicViaDoH("www.example.com", controller.signal);
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    expect(captured.map((o) => o.host)).toEqual(["1.1.1.1"]);
  });

  it("supports IPv6-only DoH and rejects private IPv6 without failover", async () => {
    const v6 = await resolvePublicViaDoH(
      "ipv6.example.com",
      new AbortController().signal,
      async (_resolver, _host, family) =>
        family === 4
          ? dnsJson(0, [])
          : dnsJson(0, [{ type: 28, data: "2606:4700:4700::1111" }]),
    );
    expect(v6).toEqual([{ address: "2606:4700:4700::1111", family: 6 }]);

    for (const badV6 of ["fc00::1", "::1"]) {
      const called: DohResolverEndpoint[] = [];
      await expect(
        resolvePublicViaDoH(
          "private6.example.com",
          new AbortController().signal,
          async (resolver, _host, family) => {
            called.push(resolver);
            return family === 4 ? dnsJson(0, []) : dnsJson(0, [{ type: 28, data: badV6 }]);
          },
        ),
      ).rejects.toThrow("无法解析为公开网络地址");
      expect(new Set(called.map((r) => r.ip))).toEqual(new Set(["1.1.1.1"]));
    }
  });

  it("enforces override-destination boundary: DoH uses literal IP without SNI and pins bundled public roots", async () => {
    const { captured } = mockDohHttpsRequests([
      { body: JSON.stringify(dnsJson(0, [{ type: 1, data: "93.184.216.34" }])) },
    ]);
    await resolvePublicViaDoH("www.example.com", new AbortController().signal);
    expect(captured).toHaveLength(1);
    const opts = captured[0];
    expect(opts.host).toBe("1.1.1.1");
    expect(opts.port).toBe(443);
    expect(opts.servername).toBeUndefined();
    expect((opts.headers as Record<string, string>)?.Host).toBe("1.1.1.1");
    expect(opts.agent).toBe(false);
    expect(opts.rejectUnauthorized).toBe(true);
    expect(opts.ca).toEqual([...tls.rootCertificates]);

    // checkServerIdentity must reject a cert that does not cover IP 1.1.1.1
    const fakeCert = {
      subject: { CN: "evil.example.com" },
      subjectaltname: "DNS:evil.example.com",
    } as tls.DetailedPeerCertificate;
    const err = opts.checkServerIdentity!("evil.example.com", fakeCert);
    expect(err).toBeInstanceOf(Error);
  });

  it("completes 0 TCP connections and sends 0 SNI/Host bytes when Fake-IP domain resolves to private IP or NXDOMAIN via DoH", async () => {
    mockDnsLookupRecords([{ address: "198.18.5.99", family: 4 }]);
    const sockets: net.Socket[] = [];
    const connected: net.Socket[] = [];
    const secureConnected: net.Socket[] = [];
    const origConnect = net.Socket.prototype.connect;
    vi.spyOn(net.Socket.prototype, "connect").mockImplementation(function (
      this: net.Socket,
      ...args: unknown[]
    ) {
      sockets.push(this);
      this.once("connect", () => connected.push(this));
      this.once("secureConnect", () => secureConnected.push(this));
      return origConnect.apply(this, args as Parameters<typeof origConnect>);
    } as typeof net.Socket.prototype.connect);

    await expect(
      fetchPublicPage("https://127-0-0-1.nip.io/", {
        dohQuery: async () => dnsJson(0, [{ type: 1, data: "127.0.0.1" }]),
      }),
    ).rejects.toThrow("无法解析为公开网络地址");
    await expect(
      fetchPublicPage("https://nonexistent.example.com/", {
        dohQuery: async () => dnsJson(3),
      }),
    ).rejects.toThrow("无法解析为公开网络地址");

    expect(sockets).toHaveLength(2);
    expect(connected).toHaveLength(0);
    expect(secureConnected).toHaveLength(0);
    for (const sock of sockets) {
      expect(sock.remoteAddress).toBeUndefined();
      expect(sock.localAddress).toBeUndefined();
      // In Node TLSSocket, bytesWritten includes unsent JS buffer (writableLength).
      // Equality proves 0 bytes were flushed to the OS socket before lookup rejected.
      expect(sock.bytesWritten - sock.writableLength).toBe(0);
      expect(sock.bytesRead).toBe(0);
      expect(sock.connecting).toBe(false);
      expect(sock.destroyed).toBe(true);
      expect(sock.readyState).toBe("closed");
    }
  });

  it("keeps R05 cross-origin redirect authorization intact under Fake-IP", async () => {
    mockDnsLookupRecords([{ address: "198.18.5.10", family: 4 }]);
    const dohHosts: string[] = [];
    const dohQuery: DohQueryFn = async (_resolver, host) => {
      dohHosts.push(host);
      return dnsJson(0, [{ type: 1, data: host === "a.example.com" ? "93.184.216.1" : "93.184.216.2" }]);
    };
    const httpHosts: string[] = [];
    vi.spyOn(https, "get").mockImplementation(((
      url: URL,
      options: https.RequestOptions,
      done: (res: IncomingMessage) => void,
    ) => {
      const req = new EventEmitter() as ClientRequest;
      void invokeLookup(options.lookup!, url.hostname, false).then(() => {
        httpHosts.push(url.hostname);
        if (url.hostname === "a.example.com") {
          const redirect = Object.assign(Readable.from([]), {
            statusCode: 302,
            headers: { location: "https://b.example.com/next" },
          });
          done(redirect as unknown as IncomingMessage);
        } else {
          const ok = Object.assign(Readable.from([Buffer.from("origin-b")]), {
            statusCode: 200,
            headers: { "content-type": "text/plain" },
          });
          done(ok as unknown as IncomingMessage);
        }
      }, (err) => req.emit("error", err));
      return req;
    }) as typeof https.get);

    await expect(
      fetchPublicText("https://a.example.com/start", {
        dohQuery,
        authorizeRedirectHop: async () => {
          throw new Error("denied");
        },
      }),
    ).rejects.toThrow("denied");
    expect(httpHosts).toEqual(["a.example.com"]);
    expect(dohHosts).toEqual(["a.example.com"]);

    httpHosts.length = 0;
    dohHosts.length = 0;
    const res = await fetchPublicText("https://a.example.com/start", {
      dohQuery,
      authorizeRedirectHop: async () => undefined,
    });
    expect(res.text).toBe("origin-b");
    expect(httpHosts).toEqual(["a.example.com", "b.example.com"]);
    expect(dohHosts).toEqual(["a.example.com", "b.example.com"]);
  });
});

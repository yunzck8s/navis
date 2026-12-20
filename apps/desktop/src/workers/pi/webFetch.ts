import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { checkServerIdentity, rootCertificates } from "node:tls";

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_CHARS = 30_000;
const MAX_REDIRECTS = 5;
const MAX_DOH_BYTES = 16 * 1024;
const MAX_DOH_ADDRESSES = 8;
const DOH_RESOLVER_TIMEOUT_MS = 3_500;
const VALID_DOH_HOSTNAME =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export interface DohResolverEndpoint {
  readonly ip: string;
  readonly path: string;
}

export type DohQueryFn = (
  resolver: DohResolverEndpoint,
  host: string,
  family: 4 | 6,
  signal: AbortSignal,
) => Promise<unknown>;

const DOH_RESOLVERS: readonly DohResolverEndpoint[] = [
  { ip: "1.1.1.1", path: "/dns-query" },
  { ip: "8.8.8.8", path: "/resolve" },
];

const fakeIpV4 = new BlockList();
fakeIpV4.addSubnet("198.18.0.0", 15, "ipv4");

class DohRejectionError extends Error {}
class DohTransientError extends Error {}

function createAbortError(reason?: unknown): Error {
  return reason instanceof Error
    ? reason
    : new DOMException("The operation was aborted.", "AbortError");
}

// Exclude special-use networks, including transition and documentation ranges.
const blocked = new BlockList();
for (const cidr of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4",
  "168.63.129.16/32",
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "3fff::/20",
]) {
  const [address, prefix] = cidr.split("/");
  blocked.addSubnet(
    address,
    Number(prefix),
    isIP(address) === 6 ? "ipv6" : "ipv4",
  );
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, "ipv4");
  return (
    family === 6 &&
    !address.includes("%") &&
    globalV6.check(address, "ipv6") &&
    !blocked.check(address, "ipv6")
  );
}

/**
 * R05 strict public URL validator.
 * Enforces:
 * - http/https only
 * - default ports 80/443 only (`url.port === ""`, rejects `:8443`, etc.)
 * - zero credentials (`username`/`password` rejected)
 * - rejects private IPs and reserved/non-public TLDs (`.localhost`, `.local`, `.example`, etc.)
 * - rejects credential-bearing query parameters
 */
export function validatePublicWebUrl(raw: string): URL {
  const invalid = new Error("仅支持不含凭据的公开 HTTP 或 HTTPS 网页");
  if (
    raw.length > 8192 ||
    !/^https?:\/\//i.test(raw) ||
    /[\s\\]/.test(raw) ||
    !URL.canParse(raw)
  ) {
    throw invalid;
  }
  const url = new URL(raw);
  if (url.port || url.username || url.password) {
    throw invalid;
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) {
    if (!isPublicAddress(host)) throw invalid;
  } else if (
    !host.includes(".") ||
    host.includes("..") ||
    /(?:^|\.)(?:localhost|local|internal|intranet|corp|lan|home|arpa|onion|test|invalid|example)\.?$/i.test(
      host,
    )
  ) {
    throw invalid;
  }
  for (const [key, value] of url.searchParams) {
    if (
      /(?:token|secret|password|passwd|authorization|credential|signature|api[_-]?key|session|cookie|^(?:key|sig|auth|code|jwt|pwd)$)/i.test(
        key,
      ) ||
      /^(?:bearer\s|sk-|ghp_|eyJ[\w-]+\.)/i.test(value)
    ) {
      throw invalid;
    }
  }
  url.hash = "";
  return url;
}

/** Preliminary URL check only. Connection-time DNS validation is mandatory. */
export function isPublicWebUrl(raw: string): boolean {
  try {
    validatePublicWebUrl(raw);
    return true;
  } catch {
    return false;
  }
}

function normalizeDohHostname(host: string): string {
  const queryName = host.endsWith(".") ? host.slice(0, -1) : host;
  if (
    queryName.length === 0 ||
    queryName.length > 253 ||
    isIP(queryName) !== 0 ||
    !VALID_DOH_HOSTNAME.test(queryName)
  ) {
    throw new DohRejectionError("无法解析为公开网络地址");
  }
  return queryName;
}

function parseDohAnswerRecords(
  payload: unknown,
  expectedFamily: 4 | 6,
): dns.LookupAddress[] {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new DohTransientError("DoH 响应格式异常");
  }
  const record = payload as Record<string, unknown>;
  const status = record.Status;
  if (typeof status !== "number" || !Number.isInteger(status)) {
    throw new DohTransientError("DoH 响应状态异常");
  }
  if (status === 2 || status === 5) {
    throw new DohTransientError(`DoH 瞬态状态码: ${status}`);
  }
  if (status !== 0) {
    throw new DohRejectionError("无法解析为公开网络地址");
  }
  const answer = record.Answer;
  if (answer === undefined || answer === null) {
    return [];
  }
  if (!Array.isArray(answer)) {
    throw new DohTransientError("DoH Answer 格式异常");
  }

  // Validate EVERY A/AAAA record across the entire Answer before deduplicating or truncating.
  const seen = new Set<string>();
  const validated: dns.LookupAddress[] = [];
  for (const entry of answer) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      continue;
    }
    const item = entry as Record<string, unknown>;
    if (item.type !== 1 && item.type !== 28) {
      continue;
    }
    const entryFamily: 4 | 6 = item.type === 1 ? 4 : 6;
    if (typeof item.data !== "string") {
      throw new DohRejectionError("无法解析为公开网络地址");
    }
    const address = item.data.trim();
    if (isIP(address) !== entryFamily || !isPublicAddress(address)) {
      throw new DohRejectionError("无法解析为公开网络地址");
    }
    if (entryFamily === expectedFamily && !seen.has(address)) {
      seen.add(address);
      validated.push({ address, family: expectedFamily });
    }
  }
  return validated.slice(0, MAX_DOH_ADDRESSES);
}

const defaultQueryDohJson: DohQueryFn = (resolver, host, family, signal) => {
  if (signal.aborted) {
    return Promise.reject(createAbortError(signal.reason));
  }
  const reqSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(DOH_RESOLVER_TIMEOUT_MS),
  ]);
  const queryType = family === 4 ? "A" : "AAAA";
  return new Promise<unknown>((resolve, reject) => {
    let settled = false;
    const settleResolve = (value: unknown) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const settleReject = (err: unknown) => {
      if (settled) return;
      settled = true;
      if (signal.aborted) {
        reject(createAbortError(signal.reason));
      } else if (err instanceof DohTransientError) {
        reject(err);
      } else {
        reject(
          new DohTransientError(
            err instanceof Error ? err.message : "DoH 请求失败",
          ),
        );
      }
    };

    // Connect by literal IPv4 without TLS SNI to prevent domain-sniffing hijack
    // and avoid DEP0123 IP SNI warnings; validate IP SAN against bundled public roots.
    const req = https.request(
      {
        host: resolver.ip,
        port: 443,
        path: `${resolver.path}?name=${encodeURIComponent(host)}&type=${queryType}`,
        method: "GET",
        agent: false,
        ca: [...rootCertificates],
        rejectUnauthorized: true,
        checkServerIdentity: (_hostname, cert) =>
          checkServerIdentity(resolver.ip, cert),
        signal: reqSignal,
        headers: {
          Host: resolver.ip,
          Accept: "application/dns-json",
        },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.destroy();
          settleReject(new DohTransientError(`DoH HTTP ${res.statusCode ?? 0}`));
          return;
        }
        const rawType = res.headers["content-type"];
        const typeHeader = Array.isArray(rawType)
          ? (rawType[0] ?? "")
          : (rawType ?? "");
        const contentType = typeHeader.split(";")[0].trim().toLowerCase();
        if (
          contentType !== "application/dns-json" &&
          contentType !== "application/json"
        ) {
          res.destroy();
          settleReject(new DohTransientError("DoH Content-Type 异常"));
          return;
        }
        const contentLength = Number(res.headers["content-length"]);
        if (Number.isFinite(contentLength) && contentLength > MAX_DOH_BYTES) {
          res.destroy();
          settleReject(new DohTransientError("DoH 响应超过 16 KiB"));
          return;
        }
        const chunks: Buffer[] = [];
        let length = 0;
        res.on("data", (chunk: Buffer) => {
          length += chunk.length;
          if (length > MAX_DOH_BYTES) {
            res.destroy();
            settleReject(new DohTransientError("DoH 响应超过 16 KiB"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("error", settleReject);
        res.on("close", () => {
          if (!settled && !res.complete) {
            settleReject(new DohTransientError("DoH 连接提前关闭"));
          }
        });
        res.on("end", () => {
          if (signal.aborted) {
            settleReject(createAbortError(signal.reason));
            return;
          }
          if (!res.complete) {
            settleReject(new DohTransientError("DoH 响应被截断"));
            return;
          }
          try {
            const text = new TextDecoder("utf-8", { fatal: true }).decode(
              Buffer.concat(chunks, length),
            );
            settleResolve(JSON.parse(text));
          } catch {
            settleReject(new DohTransientError("DoH 响应解码失败"));
          }
        });
      },
    );
    req.on("error", settleReject);
    req.end();
  });
};

export async function resolvePublicViaDoH(
  host: string,
  signal: AbortSignal,
  queryDoh: DohQueryFn = defaultQueryDohJson,
): Promise<dns.LookupAddress[]> {
  if (signal.aborted) {
    throw createAbortError(signal.reason);
  }
  const queryName = normalizeDohHostname(host);
  for (const resolver of DOH_RESOLVERS) {
    if (signal.aborted) {
      throw createAbortError(signal.reason);
    }
    try {
      const rawV4 = await queryDoh(resolver, queryName, 4, signal);
      const ipv4 = parseDohAnswerRecords(rawV4, 4);
      if (ipv4.length > 0) {
        return ipv4;
      }
      const rawV6 = await queryDoh(resolver, queryName, 6, signal);
      const ipv6 = parseDohAnswerRecords(rawV6, 6);
      if (ipv6.length > 0) {
        return ipv6;
      }
      throw new DohRejectionError("无法解析为公开网络地址");
    } catch (err) {
      if (signal.aborted) {
        throw createAbortError(signal.reason);
      }
      if (err instanceof DohRejectionError) {
        throw err;
      }
      if (err instanceof DohTransientError) {
        continue;
      }
      throw err;
    }
  }
  throw new Error(
    "域名解析到保留网段（Fake-IP），且公网 DoH 校验不可达，已拒绝连接",
  );
}

// Run inside net.connect so there is no second, unvalidated DNS lookup.
export function createPublicLookup(
  expectedHost: string,
  signal: AbortSignal,
  resolveFakeIp: (
    host: string,
    signal: AbortSignal,
  ) => Promise<dns.LookupAddress[]> = (host, sig) =>
    resolvePublicViaDoH(host, sig),
): LookupFunction {
  const expected = expectedHost.toLowerCase();
  return (host, options, callback) => {
    if (signal.aborted) {
      callback(createAbortError(signal.reason), "");
      return;
    }
    if (host.toLowerCase() !== expected) {
      callback(new Error("无法解析为公开网络地址"), "");
      return;
    }
    dns.lookup(host, { all: true }, (error, records) => {
      if (signal.aborted) {
        callback(createAbortError(signal.reason), "");
        return;
      }
      const isFakeIpOnly =
        !error &&
        records.length > 0 &&
        isIP(host) === 0 &&
        records.every(
          (item) => item.family === 4 && fakeIpV4.check(item.address, "ipv4"),
        );
      if (isFakeIpOnly) {
        resolveFakeIp(host, signal).then(
          (resolved) => {
            if (signal.aborted) {
              callback(createAbortError(signal.reason), "");
              return;
            }
            if (
              !resolved.length ||
              resolved.some((item) => !isPublicAddress(item.address))
            ) {
              callback(new Error("无法解析为公开网络地址"), "");
              return;
            }
            if (options.all) callback(null, resolved);
            else callback(null, resolved[0].address, resolved[0].family);
          },
          (err: unknown) => {
            callback(
              err instanceof Error ? err : new Error("无法解析为公开网络地址"),
              "",
            );
          },
        );
        return;
      }
      if (
        error ||
        !records.length ||
        records.some((item) => !isPublicAddress(item.address))
      ) {
        callback(new Error("无法解析为公开网络地址"), "");
        return;
      }
      if (options.all) callback(null, records);
      else callback(null, records[0].address, records[0].family);
    });
  };
}

export interface WebFetchHttpResponse {
  statusCode?: number;
  headers: http.IncomingHttpHeaders;
  [Symbol.asyncIterator](): AsyncIterator<Buffer>;
  destroy(): void;
}

export type WebFetchTransportGet = (
  url: URL,
  signal: AbortSignal,
) => Promise<WebFetchHttpResponse>;

function createDefaultTransportGet(dohQuery?: DohQueryFn): WebFetchTransportGet {
  return (url, signal) => {
    const expectedHost = url.hostname.replace(/^\[|\]$/g, "");
    const lookup = createPublicLookup(expectedHost, signal, (host, sig) =>
      resolvePublicViaDoH(host, sig, dohQuery),
    );
    return new Promise((resolve, reject) => {
      const transport = url.protocol === "https:" ? https : http;
      transport
        .get(
          url,
          {
            agent: false,
            lookup,
            signal,
            headers: {
              Accept: "text/html, text/plain, application/json, text/*;q=0.8",
              "Accept-Encoding": "identity",
              "User-Agent": "Navis-WebFetch/1.0",
            },
          },
          (res) => resolve(res),
        )
        .on("error", reject);
    });
  };
}

export interface WebFetchRedirectHop {
  fromUrl: URL;
  toUrl: URL;
  hopIndex: number;
}

export interface FetchPublicTextOptions {
  signal?: AbortSignal;
  followRedirects?: boolean;
  /**
   * R05: Mandatory per-hop cross-origin authorization callback invoked BEFORE issuing
   * the next HTTP request whenever `next.origin !== url.origin`.
   * Rejecting or throwing here ensures Origin B receives strictly 0 HTTP requests.
   */
  authorizeRedirectHop?: (hop: WebFetchRedirectHop) => Promise<void>;
  /** Injectable transport for deterministic unit/integration tests (URL validation stays real). */
  transportGet?: WebFetchTransportGet;
  /** Injectable DoH JSON query function for deterministic Fake-IP unit tests. */
  dohQuery?: DohQueryFn;
}

export async function fetchPublicText(
  raw: string,
  options?: FetchPublicTextOptions,
) {
  const followRedirects = options?.followRedirects ?? true;
  const transportGet =
    options?.transportGet ?? createDefaultTransportGet(options?.dohQuery);
  let url = validatePublicWebUrl(raw);

  for (let hop = 0; ; hop++) {
    options?.signal?.throwIfAborted();
    const hopTimeout = AbortSignal.timeout(20_000);
    const hopSignal = options?.signal
      ? AbortSignal.any([options.signal, hopTimeout])
      : hopTimeout;
    const response = await transportGet(url, hopSignal);
    try {
      const status = response.statusCode ?? 0;
      if ([301, 302, 303, 307, 308].includes(status)) {
        const locationHeader = response.headers.location;
        const location = Array.isArray(locationHeader)
          ? locationHeader[0]
          : locationHeader;
        if (
          !followRedirects ||
          !location ||
          hop >= MAX_REDIRECTS ||
          !URL.canParse(location, url)
        ) {
          throw new Error("网页重定向未获允许或次数过多");
        }
        // 1. Validate public URL, zero credentials, default ports 80/443 only (rejects :8443 and .example)
        const next = validatePublicWebUrl(new URL(location, url).href);
        // 2. Forbid HTTPS -> HTTP protocol downgrade
        if (url.protocol === "https:" && next.protocol !== "https:") {
          throw new Error("拒绝降级至 HTTP");
        }
        // 3. R05: Require explicit Origin authorization BEFORE issuing cross-origin hop!
        if (next.origin.toLowerCase() !== url.origin.toLowerCase()) {
          if (!options?.authorizeRedirectHop) {
            throw new Error(
              `跨源重定向未配置源站授权处理器：${url.origin} -> ${next.origin}`,
            );
          }
          await options.authorizeRedirectHop({
            fromUrl: url,
            toUrl: next,
            hopIndex: hop + 1,
          });
        }
        url = next;
        continue;
      }

      if (status < 200 || status >= 300) {
        throw new Error(`读取网页失败，HTTP ${status}`);
      }
      const rawType = response.headers["content-type"];
      const type = Array.isArray(rawType) ? (rawType[0] ?? "") : (rawType ?? "");
      const contentType = type.split(";")[0].trim().toLowerCase();
      const rawEncoding = response.headers["content-encoding"];
      const encoding = Array.isArray(rawEncoding)
        ? (rawEncoding[0] ?? "identity")
        : (rawEncoding ?? "identity");
      if (
        !/^(?:text\/[\w.+-]+|application\/(?:json|xml|[\w.-]+\+(?:json|xml)))$/.test(
          contentType,
        ) ||
        encoding !== "identity"
      ) {
        throw new Error("仅支持未压缩的文本网页");
      }

      const chunks: Buffer[] = [];
      let length = 0;
      const contentLength = Number(response.headers["content-length"]);
      if (Number.isFinite(contentLength) && contentLength > MAX_BYTES) {
        throw new Error("网页超过 2 MiB");
      }
      for await (const chunk of response) {
        length += chunk.length;
        if (length > MAX_BYTES) {
          throw new Error("网页超过 2 MiB");
        }
        chunks.push(chunk);
      }
      const bytes = Buffer.concat(chunks, length);
      const charset = /charset\s*=\s*["']?([\w.-]+)/i.exec(type)?.[1] ?? "utf-8";
      const text = new TextDecoder(charset).decode(bytes);
      if (text.includes("\0")) {
        throw new Error("不支持二进制数据");
      }
      return { url: url.href, status, contentType, bytes, text, truncated: false };
    } finally {
      response.destroy();
    }
  }
}

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function extractText(html: string): string {
  let hidden = "";
  const text: string[] = [];
  let start = 0;
  html = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  for (const match of html.matchAll(/<\/?([a-z][\w:-]*)(?:\s[^<>]*)?\/?>/gi)) {
    const name = match[1]?.toLowerCase();
    if (!hidden) {
      text.push(html.slice(start, match.index));
      if (
        /^(?:script|style|noscript|svg|template|iframe)$/i.test(name) &&
        !match[0].startsWith("</")
      ) {
        hidden = name;
      }
      if (/^(?:h[1-6]|p|div|br|tr|li|section|article|pre|main)$/i.test(name)) {
        text.push("\n");
      }
    } else if (match[0].startsWith("</") && name === hidden) {
      hidden = "";
    }
    start = match.index + match[0].length;
  }
  if (!hidden) text.push(html.slice(start));
  return text
    .join("")
    .replace(
      /&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi,
      (all, key: string) => {
        if (!key.startsWith("#")) {
          return Object.hasOwn(entities, key) ? entities[key] : all;
        }
        const code =
          key[1]?.toLowerCase() === "x"
            ? Number.parseInt(key.slice(2), 16)
            : Number(key.slice(1));
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
      },
    )
    .replace(/[^\S\n]+/g, " ")
    .replace(/ *\n[\s]*/g, "\n")
    .trim();
}

export async function fetchPublicPage(
  raw: string,
  options?: FetchPublicTextOptions,
) {
  const { url, status, contentType, text } = await fetchPublicText(raw, options);
  const body =
    contentType === "text/html" || contentType === "application/xhtml+xml"
      ? extractText(text)
      : text;
  return {
    url,
    status,
    text: body.slice(0, MAX_CHARS),
    truncated: body.length > MAX_CHARS,
  };
}

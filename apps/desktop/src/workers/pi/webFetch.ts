import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_CHARS = 30_000;
const MAX_REDIRECTS = 5;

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

// Run inside net.connect so there is no second, unvalidated DNS lookup.
const publicLookup: LookupFunction = (host, options, callback) => {
  dns.lookup(host, { all: true }, (error, records) => {
    if (
      !error &&
      records.length &&
      records.every(({ address }) => /^198\.(18|19)\./.test(address))
    ) {
      callback(
        new Error("域名解析到保留网段，可能启用了代理 Fake-IP，无法验证公网地址"),
        "",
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

const defaultTransportGet: WebFetchTransportGet = (url, signal) => {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === "https:" ? https : http;
    transport
      .get(
        url,
        {
          agent: false,
          lookup: publicLookup,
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
}

export async function fetchPublicText(
  raw: string,
  options?: FetchPublicTextOptions,
) {
  const followRedirects = options?.followRedirects ?? true;
  const transportGet = options?.transportGet ?? defaultTransportGet;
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

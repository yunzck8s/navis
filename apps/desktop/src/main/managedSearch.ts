import { resolve4 } from "node:dns/promises";
import { request } from "node:https";
import { rootCertificates, checkServerIdentity } from "node:tls";
import { BlockList, isIPv4 } from "node:net";

const provider = "mcp.exa.ai";
const excluded = new BlockList();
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
  "224.0.0.0/3",
]) {
  const [ip, length] = cidr.split("/");
  excluded.addSubnet(ip, Number(length));
}

export function publicSearchAddress(addresses: string[]) {
  if (!addresses.length || addresses.some((ip) => !isIPv4(ip) || excluded.check(ip))) {
    throw new Error("搜索服务地址不在允许范围内");
  }
  return addresses[0];
}

// Some system TUN resolvers return synthetic addresses from the RFC 2544
// benchmarking range. No arbitrary destination is accepted here. Require an
// exact Exa hostname and a bundled public CA chain before HTTP bytes flow.
export function exaAddress(addresses: string[]) {
  if (addresses.length === 1 && isIPv4(addresses[0]) && /^198\.1[89]\./.test(addresses[0]))
    return addresses[0];
  return publicSearchAddress(addresses);
}

// Only Main constructs the request. Use one pinned IPv4 literal for the socket
// and the fixed hostname for SNI/certificate validation. No proxy, retries,
// cookies, redirect following, page fetches or model-controlled parameters.
export async function searchExa(query: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const address = exaAddress(await resolve4(provider));
  signal.throwIfAborted();
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "web_search_exa",
      arguments: { query, numResults: 5 },
    },
  });
  return new Promise<string>((resolve, reject) => {
    const fail = () => reject(new Error("Exa 请求失败，请检查网络、服务限额或稍后重试"));
    const req = request(
      {
        hostname: address,
        port: 443,
        servername: provider,
        rejectUnauthorized: true,
        ca: [...rootCertificates],
        checkServerIdentity: (_hostname, cert) => checkServerIdentity(provider, cert),
        agent: false,
        method: "POST",
        path: "/mcp?tools=web_search_exa",
        signal,
        timeout: 15000,
        headers: {
          Host: provider,
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
          Accept: "application/json, text/event-stream",
          "x-exa-source": "pi-web-access",
        },
      },
      (res) => {
        const mime = res.headers["content-type"]?.split(";")[0].trim().toLowerCase();
        if (
          res.statusCode !== 200 ||
          (mime !== "application/json" && mime !== "text/event-stream")
        ) {
          res.destroy();
          fail();
          return;
        }
        const parts: Buffer[] = [];
        let bytes = 0;
        res.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > 512 * 1024) {
            res.destroy();
            fail();
            return;
          }
          parts.push(chunk);
        });
        res.on("error", fail);
        res.on("end", () => {
          if (!res.complete || signal.aborted) return fail();
          try {
            resolve(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(parts)));
          } catch {
            fail();
          }
        });
      },
    );
    req.once("timeout", () => req.destroy(new Error("timeout")));
    req.once("error", fail);
    req.end(body);
  });
}

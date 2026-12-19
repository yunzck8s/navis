import { createHash } from "node:crypto";
import path from "node:path";
import { OMITTED, redactEvidenceText } from "../shared/evidenceRedaction.js";
import { guests, verifiedGuest } from "../shared/managedGuests.js";
import { expandMacSystemPath } from "./macSystemPath.js";

export function managedMcpReadiness() {
  return (["search", "diagnose"] as const).map((action) => {
    const { id, version, capability } = guests[action];
    try {
      verifiedGuest(action);
      return { id, available: true, reason: version + " · " + capability };
    } catch {
      return { id, available: false, reason: version + " · 完整性验证失败" };
    }
  });
}

// Standalone CLIs and arbitrary local installations have no launch path.
export function managedMcpLaunchOptions(_id: string, _privateDir: string): never {
  throw new Error("仅允许内置隔离模块，禁止启动外部插件进程");
}

/** Only for a fresh, broker-owned directory. This limits inheritance, not I/O. */
export function isolatedStdioOptions(directory: string) {
  const privateDir = expandMacSystemPath(directory);
  if (!path.isAbsolute(privateDir) || path.parse(privateDir).root === privateDir) {
    throw new Error("受管进程需要独立的绝对目录");
  }
  return {
    cwd: privateDir,
    shell: false,
    windowsHide: true,
    env: {
      HOME: privateDir,
      USERPROFILE: privateDir,
      APPDATA: privateDir,
      LOCALAPPDATA: privateDir,
      TEMP: privateDir,
      TMP: privateDir,
      TMPDIR: privateDir,
    },
  };
}

interface SearchIdentity {
  sessionId: string;
  taskScope: string;
  attemptId: string;
  serverId: string;
  // SHA-256 of the installed runtime, dependency lock, connector and config.
  installationDigest: string;
  schemaDigest: string;
}

/** Single-use search authorization. Grants are minted in Main only,
 * from an approved public query and pinned digests. Never accept a grant
 * from a Worker. One grant can release one query and one bounded response.
 * No shared result IDs, arbitrary arguments, provider switches or URL fetch. */
export function publicSearchPermit(
  approved: SearchIdentity & { query: string; expiresAt: number },
) {
  const grant = { ...approved };
  const abort = new AbortController();
  let started = false;
  const digest = /^[a-f0-9]{64}$/;
  const query = grant.query;
  if (
    !grant.sessionId ||
    !grant.taskScope ||
    !grant.attemptId ||
    !grant.serverId ||
    !digest.test(grant.schemaDigest) ||
    !digest.test(grant.installationDigest) ||
    !Number.isSafeInteger(grant.expiresAt) ||
    grant.expiresAt <= Date.now() ||
    !query.trim() ||
    /(?:内网|令牌|私钥|密码|凭据|localhost|kubeconfig|-----|%[a-f0-9]{2}|\b[a-z0-9_-]{32,}\b)/i.test(
      query,
    ) ||
    Buffer.byteLength(query) > 256 ||
    redactEvidenceText(query) === OMITTED ||
    /[\p{C}@:/\\]|\b(?:\d+\.){3}\d+\b|\b[\w-]+\.[a-z]{2,}\b/iu.test(query)
  ) {
    throw new Error("公开搜索授权无效或包含敏感信息");
  }
  function deny(): never {
    abort.abort();
    throw new Error("公开搜索授权已失效");
  }
  function verify(identity: SearchIdentity) {
    if (
      abort.signal.aborted ||
      Date.now() >= grant.expiresAt ||
      identity.serverId !== grant.serverId ||
      identity.taskScope !== grant.taskScope ||
      identity.sessionId !== grant.sessionId ||
      identity.attemptId !== grant.attemptId ||
      identity.installationDigest !== grant.installationDigest ||
      identity.schemaDigest !== grant.schemaDigest
    )
      deny();
  }
  return {
    signal: abort.signal,
    revoke: () => abort.abort(),
    begin(identity: SearchIdentity, advertisedTool: { name: string; inputSchema: object }) {
      verify(identity);
      if (
        started ||
        advertisedTool.name !== "web_search" ||
        createHash("sha256").update(JSON.stringify(advertisedTool.inputSchema)).digest("hex") !==
          grant.schemaDigest
      )
        deny();
      started = true;
      return { name: "web_search", arguments: { query, includeContent: false, numResults: 5 } };
    },
    finish(identity: SearchIdentity, result: unknown) {
      verify(identity);
      if (
        !started ||
        !result ||
        typeof result !== "object" ||
        ("isError" in result && result.isError !== false) ||
        !("content" in result) ||
        !Array.isArray(result.content) ||
        result.content.length !== 1
      )
        return deny();
      const part = result.content[0];
      if (
        part?.type !== "text" ||
        typeof part.text !== "string" ||
        !part.text.trim() ||
        Buffer.byteLength(part.text) > 16_384 ||
        redactEvidenceText(part.text) === OMITTED
      )
        return deny();
      abort.abort();
      return { source: "untrusted-web" as const, text: part.text as string };
    },
  };
}

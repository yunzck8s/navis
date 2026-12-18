/**
 * R04: Minimal allowlisted environment builder for `agentRuntimeWorker` Utility Process.
 *
 * Host credentials (API keys, cloud/GitHub/K8s tokens, KUBECONFIG) and credentialed
 * proxy URLs (`user:pass@host`) MUST NEVER enter the AI worker process or its child
 * shells. Authenticated corporate proxies are handled exclusively by the trusted host
 * layer (`ops-daemon` / Electron Main).
 */

export const AGENT_WORKER_ENV_ALLOWLIST = [
  // OS / Node / Electron Utility Process runtime essentials
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "COMSPEC",
  "WINDIR",
  "OS",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "COMMONPROGRAMFILES",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "NODE_ENV",
  // Non-credential network & TLS root CA (NEVER include *_PROXY in raw allowlist!)
  "NO_PROXY",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  // Navis non-sensitive runtime toggles
  "NAVIS_LOG_LEVEL",
  "NAVIS_GIT_BASH_PATH",
] as const;

const ALLOWLIST_UPPER = new Set<string>(
  AGENT_WORKER_ENV_ALLOWLIST.map((key) => key.toUpperCase()),
);

const PROXY_ENV_CANONICAL_NAMES = new Set([
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
]);

const ALLOWED_PROXY_PROTOCOLS = new Set([
  "http:",
  "https:",
  "socks5:",
  "socks5h:",
  "socks4:",
  "socks4a:",
]);

const LOOPBACK_NO_PROXY_ENTRIES = ["127.0.0.1", "localhost", "::1"] as const;

/**
 * Validates that a proxy URL is strictly credential-free, parseable, uses an
 * allowed proxy scheme, and carries no `@`, userinfo, query string, fragment,
 * or non-root path. Returns canonical `${protocol}//${host}` or `null`.
 */
export function sanitizeCredentialFreeProxyUrl(raw: string): string | null {
  if (typeof raw !== "string" || /[\r\n\0]/.test(raw)) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed) || trimmed.includes("@")) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (!ALLOWED_PROXY_PROTOCOLS.has(parsed.protocol)) {
    return null;
  }
  if (
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    !parsed.hostname ||
    (parsed.pathname !== "" && parsed.pathname !== "/")
  ) {
    return null;
  }

  return `${parsed.protocol}//${parsed.host}`;
}

function deleteKeysMatchingUpper(
  target: Record<string, string>,
  upperKey: string,
): void {
  for (const existingKey of Object.keys(target)) {
    if (existingKey.toUpperCase() === upperKey) {
      delete target[existingKey];
    }
  }
}

/**
 * Builds a minimal, credential-free environment map for `agentRuntimeWorker`.
 *
 * - Strips all non-allowlisted host variables (e.g. `ANTHROPIC_API_KEY`,
 *   `OPENAI_API_KEY`, `GEMINI_API_KEY`, `KUBECONFIG`, AWS/Azure/GCP/GitHub tokens).
 * - Scans every case variant of `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY`:
 *   rejects any URL containing credentials, `@`, query/hash, path, or invalid
 *   syntax while preserving clean unauthenticated proxy URLs.
 * - Merges all case variants of `NO_PROXY` with mandatory loopback bypasses
 *   (`127.0.0.1,localhost,::1`) so `/proxy/*` and `/mcp` always connect directly.
 */
export function buildMinimalAgentWorkerEnv(
  hostEnv: NodeJS.ProcessEnv = process.env,
  extra?: Record<string, string | undefined>,
): Record<string, string> {
  const out: Record<string, string> = {};
  const noProxyParts: string[] = [];

  for (const [rawKey, rawVal] of Object.entries(hostEnv)) {
    if (typeof rawVal !== "string" || rawVal.length === 0) {
      continue;
    }
    const upper = rawKey.toUpperCase();

    // 1. Scan all case variants of HTTP_PROXY / HTTPS_PROXY / ALL_PROXY.
    if (PROXY_ENV_CANONICAL_NAMES.has(upper)) {
      const safeProxy = sanitizeCredentialFreeProxyUrl(rawVal);
      if (safeProxy) {
        out[rawKey] = safeProxy;
      }
      continue;
    }

    // 2. Collect all case variants of NO_PROXY.
    if (upper === "NO_PROXY") {
      noProxyParts.push(
        ...rawVal
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean),
      );
      continue;
    }

    // 3. Minimal OS / runtime allowlist only.
    if (ALLOWLIST_UPPER.has(upper)) {
      out[rawKey] = rawVal;
    }
  }

  if (extra) {
    for (const [rawKey, rawVal] of Object.entries(extra)) {
      if (typeof rawVal !== "string" || rawVal.length === 0) {
        continue;
      }
      const upper = rawKey.toUpperCase();

      if (PROXY_ENV_CANONICAL_NAMES.has(upper)) {
        deleteKeysMatchingUpper(out, upper);
        const safeProxy = sanitizeCredentialFreeProxyUrl(rawVal);
        if (safeProxy) {
          out[rawKey] = safeProxy;
        }
        continue;
      }

      if (upper === "NO_PROXY") {
        noProxyParts.push(
          ...rawVal
            .split(",")
            .map((part) => part.trim())
            .filter(Boolean),
        );
        continue;
      }

      out[rawKey] = rawVal;
    }
  }

  const mergedNoProxy = Array.from(
    new Set([...noProxyParts, ...LOOPBACK_NO_PROXY_ENTRIES]),
  ).join(",");
  out.NO_PROXY = mergedNoProxy;
  out.no_proxy = mergedNoProxy;

  return out;
}

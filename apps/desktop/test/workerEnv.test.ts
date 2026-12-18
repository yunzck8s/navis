import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  buildMinimalAgentWorkerEnv,
  sanitizeCredentialFreeProxyUrl,
} from "../src/shared/workerEnv.js";

describe("sanitizeCredentialFreeProxyUrl (R04)", () => {
  it("rejects credentialed, malformed, query/hash, path-bearing, and disallowed proxy URLs", () => {
    const rejected = [
      "",
      "   ",
      "http://alice:NAVIS_SECRET_1@proxy.corp:8080",
      "https://bob:NAVIS_SECRET_2@proxy.corp:8443",
      "http://user@proxy.corp:8080",
      "http://:onlypass@proxy.corp:8080",
      "http://proxy.corp:8080/foo@bar",
      "http://proxy.corp:8080?token=SECRET",
      "http://proxy.corp:8080/?api_key=SECRET",
      "http://proxy.corp:8080#frag",
      "http://proxy.corp:8080/auth/secret-token",
      "ftp://proxy.corp:21",
      "file:///etc/passwd",
      "user:pass@10.0.0.1:1080",
      "proxy.corp:8080",
      "http://proxy.corp:8080\nX-Injected: 1",
      "http://proxy.corp:8080\r\n",
      "http://proxy.corp:8080\0",
      "http://proxy corp:8080",
    ];

    for (const raw of rejected) {
      expect(sanitizeCredentialFreeProxyUrl(raw), `expected reject: ${JSON.stringify(raw)}`).toBeNull();
    }
  });

  it("preserves clean unauthenticated proxy URLs in canonical form", () => {
    expect(sanitizeCredentialFreeProxyUrl("http://proxy.corp:8080")).toBe(
      "http://proxy.corp:8080",
    );
    expect(sanitizeCredentialFreeProxyUrl("  https://proxy.corp:3128/  ")).toBe(
      "https://proxy.corp:3128",
    );
    expect(sanitizeCredentialFreeProxyUrl("socks5://10.0.0.5:1080")).toBe(
      "socks5://10.0.0.5:1080",
    );
    expect(sanitizeCredentialFreeProxyUrl("socks5h://[::1]:1080")).toBe(
      "socks5h://[::1]:1080",
    );
    expect(sanitizeCredentialFreeProxyUrl("socks4://proxy.internal:1080")).toBe(
      "socks4://proxy.internal:1080",
    );
    expect(sanitizeCredentialFreeProxyUrl("socks4a://proxy.internal:1080")).toBe(
      "socks4a://proxy.internal:1080",
    );
  });
});

describe("buildMinimalAgentWorkerEnv (R04)", () => {
  it("strips all host credentials and mixed-case credentialed proxies while keeping clean proxy, OS essentials, and loopback NO_PROXY", () => {
    const hostEnv: NodeJS.ProcessEnv = {
      // OS / runtime essentials
      PATH: "C:\\Windows\\System32;C:\\Program Files\\nodejs",
      SystemRoot: "C:\\Windows",
      COMSPEC: "C:\\Windows\\System32\\cmd.exe",
      TEMP: "C:\\Users\\dev\\AppData\\Local\\Temp",
      USERPROFILE: "C:\\Users\\dev",
      NODE_ENV: "production",
      NODE_EXTRA_CA_CERTS: "C:\\certs\\corp-ca.pem",
      NAVIS_GIT_BASH_PATH: "C:\\Program Files\\Git\\bin\\bash.exe",

      // Host credential sentinels (MUST NOT leak)
      ANTHROPIC_API_KEY: "sk-ant-SENTINEL_ANTHROPIC_KEY",
      OPENAI_API_KEY: "sk-proj-SENTINEL_OPENAI_KEY",
      GEMINI_API_KEY: "AIza-SENTINEL_GEMINI_KEY",
      GOOGLE_API_KEY: "AIza-SENTINEL_GOOGLE_KEY",
      KUBECONFIG: "C:\\Users\\dev\\.kube\\SENTINEL_KUBECONFIG",
      AWS_ACCESS_KEY_ID: "AKIA_SENTINEL_AWS_KEY",
      AWS_SECRET_ACCESS_KEY: "SENTINEL_AWS_SECRET",
      AWS_SESSION_TOKEN: "SENTINEL_AWS_SESSION",
      AZURE_CLIENT_SECRET: "SENTINEL_AZURE_SECRET",
      GOOGLE_APPLICATION_CREDENTIALS: "C:\\creds\\SENTINEL_GCP.json",
      GITHUB_TOKEN: "ghp_SENTINEL_GITHUB_TOKEN",
      GH_TOKEN: "gho_SENTINEL_GH_TOKEN",
      SSH_AUTH_SOCK: "/tmp/SENTINEL_SSH_AGENT",
      CUSTOM_DB_PASSWORD: "SENTINEL_DB_PASSWORD",

      // Credentialed / malformed proxy URLs across mixed case variants (MUST NOT leak)
      HTTP_PROXY: "http://alice:NAVIS_PROXY_SENTINEL_1@127.0.0.1:8888",
      https_proxy: "https://bob:NAVIS_PROXY_SENTINEL_2@proxy.corp:8443",
      All_Proxy: "user:NAVIS_PROXY_SENTINEL_3@proxy.corp:3128",

      // Clean unauthenticated proxy URL (preserved)
      HTTPS_PROXY: "http://proxy.corp.local:8080/",

      // Existing NO_PROXY entries (merged with loopback)
      NO_PROXY: "corp.internal,10.0.0.0/8",
      no_proxy: "corp.internal, .svc.cluster.local ",
    };

    const env = buildMinimalAgentWorkerEnv(hostEnv, {
      NAVIS_LOG_LEVEL: "debug",
      NO_PROXY: "extra.local",
      http_proxy: "http://leaked:NAVIS_PROXY_SENTINEL_4@bad.proxy:8080",
    });

    // Preserved OS / runtime essentials & clean proxy
    expect(env.PATH).toBe(hostEnv.PATH);
    expect(env.SystemRoot).toBe(hostEnv.SystemRoot);
    expect(env.COMSPEC).toBe(hostEnv.COMSPEC);
    expect(env.TEMP).toBe(hostEnv.TEMP);
    expect(env.USERPROFILE).toBe(hostEnv.USERPROFILE);
    expect(env.NODE_ENV).toBe("production");
    expect(env.NODE_EXTRA_CA_CERTS).toBe(hostEnv.NODE_EXTRA_CA_CERTS);
    expect(env.NAVIS_GIT_BASH_PATH).toBe(hostEnv.NAVIS_GIT_BASH_PATH);
    expect(env.NAVIS_LOG_LEVEL).toBe("debug");
    expect(env.HTTPS_PROXY).toBe("http://proxy.corp.local:8080");

    // Stripped credentialed proxy variants (including from `extra`)
    expect(env.HTTP_PROXY).toBeUndefined();
    expect(env.http_proxy).toBeUndefined();
    expect(env.https_proxy).toBeUndefined();
    expect(env.All_Proxy).toBeUndefined();

    // Zero host secrets or proxy credential sentinels anywhere in keys or values
    const serialized = JSON.stringify(env);
    expect(serialized).not.toContain("SENTINEL");
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.GEMINI_API_KEY).toBeUndefined();
    expect(env.KUBECONFIG).toBeUndefined();
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.AZURE_CLIENT_SECRET).toBeUndefined();
    expect(env.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.GH_TOKEN).toBeUndefined();

    // Loopback NO_PROXY merged and deduplicated in both NO_PROXY and no_proxy
    const expectedNoProxy = [
      "corp.internal",
      "10.0.0.0/8",
      ".svc.cluster.local",
      "extra.local",
      "127.0.0.1",
      "localhost",
      "::1",
    ].join(",");
    expect(env.NO_PROXY).toBe(expectedNoProxy);
    expect(env.no_proxy).toBe(expectedNoProxy);
  });

  it("spawns a real child Node process with sanitized minimal env and zero leaked sentinels", () => {
    const poisonedHostEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ANTHROPIC_API_KEY: "sk-ant-CHILD_SENTINEL_ANTHROPIC",
      OPENAI_API_KEY: "sk-CHILD_SENTINEL_OPENAI",
      GEMINI_API_KEY: "AIza-CHILD_SENTINEL_GEMINI",
      KUBECONFIG: "/tmp/CHILD_SENTINEL_KUBECONFIG",
      AWS_SECRET_ACCESS_KEY: "CHILD_SENTINEL_AWS",
      GITHUB_TOKEN: "ghp_CHILD_SENTINEL_GH",
      HTTP_PROXY: "http://alice:CHILD_PROXY_SENTINEL_1@127.0.0.1:8888",
      https_proxy: "https://bob:CHILD_PROXY_SENTINEL_2@proxy.corp:8443",
      All_Proxy: "user:CHILD_PROXY_SENTINEL_3@proxy.corp:3128",
    };

    const childEnv = buildMinimalAgentWorkerEnv(poisonedHostEnv, {
      NAVIS_LOG_LEVEL: "info",
    });

    const result = spawnSync(
      process.execPath,
      ["-e", "process.stdout.write(JSON.stringify(process.env))"],
      {
        env: childEnv,
        encoding: "utf8",
        timeout: 10_000,
      },
    );

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain("CHILD_SENTINEL");
    expect(result.stdout).not.toContain("CHILD_PROXY_SENTINEL");

    const observedEnv = JSON.parse(result.stdout) as Record<string, string>;
    const upperKeys = new Map(
      Object.entries(observedEnv).map(([k, v]) => [k.toUpperCase(), v]),
    );

    expect(upperKeys.get("ANTHROPIC_API_KEY")).toBeUndefined();
    expect(upperKeys.get("OPENAI_API_KEY")).toBeUndefined();
    expect(upperKeys.get("GEMINI_API_KEY")).toBeUndefined();
    expect(upperKeys.get("KUBECONFIG")).toBeUndefined();
    expect(upperKeys.get("AWS_SECRET_ACCESS_KEY")).toBeUndefined();
    expect(upperKeys.get("GITHUB_TOKEN")).toBeUndefined();
    expect(upperKeys.get("HTTP_PROXY")).toBeUndefined();
    expect(upperKeys.get("HTTPS_PROXY")).toBeUndefined();
    expect(upperKeys.get("ALL_PROXY")).toBeUndefined();
    expect(upperKeys.get("NAVIS_LOG_LEVEL")).toBe("info");

    const noProxy = upperKeys.get("NO_PROXY") ?? "";
    expect(noProxy.split(",")).toEqual(
      expect.arrayContaining(["127.0.0.1", "localhost", "::1"]),
    );
  });
});

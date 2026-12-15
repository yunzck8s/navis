// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  isSshErrorCode,
  parseSshError,
  type SshErrorActionHint,
  type SshErrorCode,
} from "./sshError";

describe("parseSshError", () => {
  it("strips nested Electron EIPC prefixes and parses NAVIS_SSH_ERR envelope", () => {
    const envelope = {
      code: "AUTH_FAILED",
      httpStatus: 401,
      sshReason: "publickey_rejected",
      message: "ssh: handshake failed: ssh: unable to authenticate",
      details: ["tried methods: publickey, password"],
      retryable: false,
    };
    const err = new Error(
      `Error invoking remote method '$eipc_message$_navis.ssh_$_testConnection': Error: ops-daemon POST /api/ssh/hosts/h1/test failed: HTTP 401 - ${envelope.message} NAVIS_SSH_ERR:${JSON.stringify(envelope)}`,
    );

    const parsed = parseSshError(err);
    expect(parsed).toEqual({
      code: "AUTH_FAILED",
      httpStatus: 401,
      sshReason: "publickey_rejected",
      title: "SSH 认证失败 (401)",
      message: `远端主机拒绝了当前凭据，请检查用户名、密码或私钥配置：${envelope.message}`,
      details: ["tried methods: publickey, password"],
      retryable: false,
      rawMessage: `ops-daemon POST /api/ssh/hosts/h1/test failed: HTTP 401 - ${envelope.message}`,
      actionHint: "auth",
    });
  });

  it("maps every SshErrorCode envelope to localized title, retryable default, and actionHint", () => {
    const cases: Array<{
      code: SshErrorCode;
      httpStatus?: number;
      expectedTitle: string;
      expectedRetryable: boolean;
      expectedHint?: SshErrorActionHint;
    }> = [
      {
        code: "AUTH_FAILED",
        httpStatus: 401,
        expectedTitle: "SSH 认证失败 (401)",
        expectedRetryable: false,
        expectedHint: "auth",
      },
      {
        code: "KEY_PASSPHRASE_REQUIRED",
        httpStatus: 401,
        expectedTitle: "私钥需要解锁口令 (401)",
        expectedRetryable: false,
        expectedHint: "auth",
      },
      {
        code: "HOST_KEY_MISMATCH",
        httpStatus: 409,
        expectedTitle: "主机指纹变更警告 (409)",
        expectedRetryable: false,
        expectedHint: "verify_host_key",
      },
      {
        code: "HOST_KEY_UNTRUSTED",
        httpStatus: 409,
        expectedTitle: "主机指纹尚未信任 (409)",
        expectedRetryable: false,
        expectedHint: "verify_host_key",
      },
      {
        code: "PERMISSION_DENIED",
        httpStatus: 403,
        expectedTitle: "远端权限不足 (403)",
        expectedRetryable: false,
        expectedHint: "diagnose",
      },
      {
        code: "SUDO_DENIED",
        httpStatus: 403,
        expectedTitle: "sudo 提权被拒绝 (403)",
        expectedRetryable: false,
        expectedHint: "diagnose",
      },
      {
        code: "NOT_FOUND",
        httpStatus: 404,
        expectedTitle: "路径或目标不存在 (404)",
        expectedRetryable: false,
        expectedHint: undefined,
      },
      {
        code: "FILE_TOO_LARGE",
        httpStatus: 413,
        expectedTitle: "文件超过编辑器上限 (413)",
        expectedRetryable: false,
        expectedHint: undefined,
      },
      {
        code: "INVALID",
        httpStatus: 400,
        expectedTitle: "请求参数无效 (400)",
        expectedRetryable: false,
        expectedHint: undefined,
      },
      {
        code: "SFTP_UNAVAILABLE",
        httpStatus: 501,
        expectedTitle: "SFTP 子系统不可用 (501)",
        expectedRetryable: false,
        expectedHint: "diagnose",
      },
      {
        code: "EXEC_REJECTED",
        httpStatus: 501,
        expectedTitle: "SSH Exec 通道被禁用 (501)",
        expectedRetryable: false,
        expectedHint: "diagnose",
      },
      {
        code: "UNREACHABLE",
        httpStatus: 503,
        expectedTitle: "远端主机不可达 (503)",
        expectedRetryable: true,
        expectedHint: "reconnect",
      },
      {
        code: "PROXY_ERROR",
        httpStatus: 502,
        expectedTitle: "代理或跳板机连接失败 (502)",
        expectedRetryable: true,
        expectedHint: "diagnose",
      },
      {
        code: "TIMEOUT",
        httpStatus: 504,
        expectedTitle: "SSH 操作超时 (504)",
        expectedRetryable: true,
        expectedHint: "reconnect",
      },
      {
        code: "VAULT_LOCKED",
        httpStatus: 423,
        expectedTitle: "凭据密钥库未解锁 (423)",
        expectedRetryable: true,
        expectedHint: "reconnect",
      },
      {
        code: "DAEMON_DISCONNECTED",
        httpStatus: 503,
        expectedTitle: "本地守护进程未连接",
        expectedRetryable: true,
        expectedHint: "reconnect",
      },
      {
        code: "INTERNAL",
        httpStatus: 500,
        expectedTitle: "SSH 操作执行失败",
        expectedRetryable: false,
        expectedHint: "diagnose",
      },
    ];

    for (const tc of cases) {
      expect(isSshErrorCode(tc.code)).toBe(true);
      const parsed = parseSshError(
        `NAVIS_SSH_ERR:${JSON.stringify({
          code: tc.code,
          httpStatus: tc.httpStatus,
          message: `detail for ${tc.code}`,
        })}`,
      );
      expect(parsed.code).toBe(tc.code);
      expect(parsed.httpStatus).toBe(tc.httpStatus);
      expect(parsed.title).toBe(tc.expectedTitle);
      expect(parsed.retryable).toBe(tc.expectedRetryable);
      expect(parsed.actionHint).toBe(tc.expectedHint);
      expect(parsed.message).toContain(`detail for ${tc.code}`);
    }
  });

  it("handles INVALID (422) title and nested braces/escaped quotes inside NAVIS_SSH_ERR JSON", () => {
    const envelope = {
      code: "INVALID",
      httpStatus: 422,
      message: 'field "proxyJump" has invalid object {"hop": 1}',
      details: ["port must be in 1..65535"],
      retryable: false,
    };
    const parsed = parseSshError(
      new Error(`NAVIS_SSH_ERR: ${JSON.stringify(envelope)}`),
    );

    expect(parsed.code).toBe("INVALID");
    expect(parsed.httpStatus).toBe(422);
    expect(parsed.title).toBe("参数校验失败 (422)");
    expect(parsed.details).toEqual(["port must be in 1..65535"]);
    expect(parsed.message).toContain('{"hop": 1}');
  });

  it("parses direct structured WS error frame objects", () => {
    const parsed = parseSshError({
      code: "HOST_KEY_MISMATCH",
      httpStatus: 409,
      message: "SHA256:abc differs from saved SHA256:xyz",
      details: ["expected: SHA256:xyz", "actual: SHA256:abc"],
      retryable: false,
    });

    expect(parsed.code).toBe("HOST_KEY_MISMATCH");
    expect(parsed.actionHint).toBe("verify_host_key");
    expect(parsed.details).toEqual([
      "expected: SHA256:xyz",
      "actual: SHA256:abc",
    ]);
  });

  it("classifies raw text and HTTP status fallbacks when NAVIS_SSH_ERR tag is absent", () => {
    const cases: Array<[string, SshErrorCode, number, SshErrorActionHint?]> = [
      [
        "Error invoking remote method '$eipc_message$x': Error: ops-daemon is not connected",
        "DAEMON_DISCONNECTED",
        503,
        "reconnect",
      ],
      [
        "ops-daemon POST /api/ssh/hosts failed: HTTP 423 - vault is locked",
        "VAULT_LOCKED",
        423,
        "reconnect",
      ],
      [
        "ssh: cannot decode encrypted private keys without passphrase",
        "KEY_PASSPHRASE_REQUIRED",
        401,
        "auth",
      ],
      [
        "knownhosts: key mismatch for 10.0.0.12:22",
        "HOST_KEY_MISMATCH",
        409,
        "verify_host_key",
      ],
      [
        "knownhosts: key is unknown for prod-db:22",
        "HOST_KEY_UNTRUSTED",
        409,
        "verify_host_key",
      ],
      [
        "ops-daemon POST /api/ssh/sftp/elevate failed: HTTP 403 - sudo: a password is required",
        "SUDO_DENIED",
        403,
        "diagnose",
      ],
      [
        "ops-daemon POST /api/ssh/sftp/list failed: HTTP 501 - sftp subsystem request failed",
        "SFTP_UNAVAILABLE",
        501,
        "diagnose",
      ],
      [
        "ops-daemon POST /api/ssh/monitor failed: HTTP 501 - exec request failed on bastion",
        "EXEC_REJECTED",
        501,
        "diagnose",
      ],
      [
        "ops-daemon POST /api/ssh/sftp/read failed: HTTP 413 - file too large (exceeds 10MB)",
        "FILE_TOO_LARGE",
        413,
        undefined,
      ],
      [
        "ops-daemon POST /api/ssh/hosts/h1/test failed: HTTP 502 - proxyjump bastion-01 refused",
        "PROXY_ERROR",
        502,
        "diagnose",
      ],
      [
        "TimeoutError: The operation was aborted due to timeout",
        "TIMEOUT",
        504,
        "reconnect",
      ],
      [
        "dial tcp 10.0.0.8:22: connect: connection refused",
        "UNREACHABLE",
        503,
        "reconnect",
      ],
      [
        "ops-daemon GET /api/ssh/sftp/stat failed: HTTP 404 - no such file",
        "NOT_FOUND",
        404,
        undefined,
      ],
      [
        "ops-daemon POST /api/ssh/sftp/write failed: HTTP 403 - permission denied",
        "PERMISSION_DENIED",
        403,
        "diagnose",
      ],
      [
        "ops-daemon POST /api/ssh/hosts failed: HTTP 400 - host is required",
        "INVALID",
        400,
        undefined,
      ],
    ];

    for (const [msg, expectedCode, expectedStatus, expectedHint] of cases) {
      const parsed = parseSshError(new Error(msg));
      expect(parsed.code).toBe(expectedCode);
      expect(parsed.httpStatus).toBe(expectedStatus);
      expect(parsed.actionHint).toBe(expectedHint);
    }
  });

  it("handles unknown codes, malformed JSON, and null/undefined gracefully", () => {
    expect(isSshErrorCode("NOT_A_CODE")).toBe(false);
    expect(isSshErrorCode(123)).toBe(false);

    const fromNull = parseSshError(null);
    expect(fromNull.code).toBe("INTERNAL");
    expect(fromNull.title).toBe("SSH 操作执行失败");
    expect(fromNull.rawMessage).toBe("未知错误");

    const fromBadJson = parseSshError("NAVIS_SSH_ERR:{bad-json");
    expect(fromBadJson.code).toBe("INTERNAL");
    expect(fromBadJson.actionHint).toBe("diagnose");

    const fromUnknownCode = parseSshError(
      `NAVIS_SSH_ERR:${JSON.stringify({ code: "FUTURE_CODE", message: "boom" })}`,
    );
    expect(fromUnknownCode.code).toBe("INTERNAL");
    expect(fromUnknownCode.message).toContain("boom");

    // Direct Go ErrorResponse object using `error` key when `message` is absent
    const fromDirectErrorField = parseSshError({
      code: "AUTH_FAILED",
      httpStatus: 401,
      error: "ssh: handshake failed: permission denied (publickey)",
    });
    expect(fromDirectErrorField.code).toBe("AUTH_FAILED");
    expect(fromDirectErrorField.message).toContain(
      "ssh: handshake failed: permission denied (publickey)",
    );
  });
});

// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { parseK8sError } from "../k8sError";

describe("parseK8sError", () => {
  it("strips Electron remote method prefix and parses NAVIS_K8S_ERR envelope", () => {
    const envelope = {
      code: "FORBIDDEN",
      httpStatus: 403,
      k8sReason: "Forbidden",
      message:
        'deployments.apps "web" is forbidden: User "dev" cannot patch resource "deployments"',
      retryable: false,
    };
    const err = new Error(
      `Error invoking remote method '$eipc_message$abc123': Error: ops-daemon POST /api/k8s/clusters/c1/apply failed: HTTP 403 - ${envelope.message} NAVIS_K8S_ERR:${JSON.stringify(envelope)}`,
    );

    const parsed = parseK8sError(err);
    expect(parsed).toEqual({
      code: "FORBIDDEN",
      httpStatus: 403,
      title: "缺少集群权限 (403)",
      message: `当前集群凭据无权执行该操作：${envelope.message}`,
      details: undefined,
      retryable: false,
      rawMessage: `ops-daemon POST /api/k8s/clusters/c1/apply failed: HTTP 403 - ${envelope.message}`,
      actionHint: "diagnose",
    });
  });

  it("maps CONFLICT (409) to open_diff hint and retryable=true", () => {
    const envelope = {
      code: "CONFLICT",
      httpStatus: 409,
      k8sReason: "Conflict",
      message: "Operation cannot be fulfilled on deployments.apps: the object has been modified",
      retryable: true,
    };
    const parsed = parseK8sError(
      new Error(`ops-daemon failed: HTTP 409 NAVIS_K8S_ERR:${JSON.stringify(envelope)}`),
    );

    expect(parsed.code).toBe("CONFLICT");
    expect(parsed.httpStatus).toBe(409);
    expect(parsed.title).toBe("资源版本冲突 (409)");
    expect(parsed.retryable).toBe(true);
    expect(parsed.actionHint).toBe("open_diff");
  });

  it("preserves details array for INVALID (422) envelopes", () => {
    const envelope = {
      code: "INVALID",
      httpStatus: 422,
      k8sReason: "Invalid",
      message: 'Deployment.apps "web" is invalid',
      details: ["spec.replicas: must be non-negative", "spec.selector: Required value"],
      retryable: false,
    };
    const parsed = parseK8sError(
      new Error(`NAVIS_K8S_ERR:${JSON.stringify(envelope)}`),
    );

    expect(parsed.code).toBe("INVALID");
    expect(parsed.httpStatus).toBe(422);
    expect(parsed.title).toBe("资源配置校验失败 (422)");
    expect(parsed.details).toEqual([
      "spec.replicas: must be non-negative",
      "spec.selector: Required value",
    ]);
    expect(parsed.retryable).toBe(false);
    expect(parsed.actionHint).toBe("diagnose");
  });

  it("maps CLUSTER_OFFLINE, TIMEOUT, UNAUTHORIZED, NOT_FOUND, ALREADY_EXISTS, RATE_LIMITED", () => {
    const offline = parseK8sError(
      `NAVIS_K8S_ERR:${JSON.stringify({
        code: "CLUSTER_OFFLINE",
        httpStatus: 503,
        message: 'cluster "prod" is offline',
        retryable: true,
      })}`,
    );
    expect(offline.title).toBe("集群未连接");
    expect(offline.actionHint).toBe("reconnect");
    expect(offline.retryable).toBe(true);

    const timeout = parseK8sError(
      `NAVIS_K8S_ERR:${JSON.stringify({
        code: "TIMEOUT",
        httpStatus: 504,
        message: "context deadline exceeded",
        retryable: true,
      })}`,
    );
    expect(timeout.title).toBe("操作超时");
    expect(timeout.actionHint).toBe("retry");
    expect(timeout.retryable).toBe(true);

    const unauth = parseK8sError(
      `NAVIS_K8S_ERR:${JSON.stringify({
        code: "UNAUTHORIZED",
        httpStatus: 401,
        message: "Unauthorized",
        retryable: false,
      })}`,
    );
    expect(unauth.title).toBe("集群认证失败 (401)");
    expect(unauth.actionHint).toBe("reconnect");

    const notFound = parseK8sError(
      `NAVIS_K8S_ERR:${JSON.stringify({
        code: "NOT_FOUND",
        httpStatus: 404,
        message: 'pods "ghost" not found',
        retryable: false,
      })}`,
    );
    expect(notFound.title).toBe("资源不存在 (404)");
    expect(notFound.actionHint).toBeUndefined();

    const exists = parseK8sError(
      `NAVIS_K8S_ERR:${JSON.stringify({
        code: "ALREADY_EXISTS",
        httpStatus: 409,
        message: 'configmaps "cfg" already exists',
        retryable: false,
      })}`,
    );
    expect(exists.title).toBe("资源已存在 (409)");
    expect(exists.actionHint).toBe("open_diff");
    expect(exists.retryable).toBe(false);

    const rateLimited = parseK8sError(
      `NAVIS_K8S_ERR:${JSON.stringify({
        code: "RATE_LIMITED",
        httpStatus: 429,
        message: "TooManyRequests",
        retryable: true,
      })}`,
    );
    expect(rateLimited.title).toBe("集群请求过于频繁 (429)");
    expect(rateLimited.actionHint).toBe("retry");
    expect(rateLimited.retryable).toBe(true);

    const pdbBlocked = parseK8sError(
      `NAVIS_K8S_ERR:${JSON.stringify({
        code: "PDB_BLOCKED",
        httpStatus: 429,
        message: "Cannot evict pod as it would violate the pod's disruption budget.",
        retryable: true,
      })}`,
    );
    expect(pdbBlocked.code).toBe("PDB_BLOCKED");
    expect(pdbBlocked.httpStatus).toBe(429);
    expect(pdbBlocked.title).toBe("PodDisruptionBudget 阻断驱逐 (429)");
    expect(pdbBlocked.actionHint).toBe("diagnose");
    expect(pdbBlocked.retryable).toBe(true);
  });

  it("classifies HTTP 429 with pdb or disruption text as PDB_BLOCKED in fallback", () => {
    const parsed = parseK8sError(
      new Error(
        "ops-daemon POST /api/k8s/clusters/c1/actions failed: HTTP 429 - Cannot evict pod as it would violate the pod's disruption budget",
      ),
    );
    expect(parsed.code).toBe("PDB_BLOCKED");
    expect(parsed.httpStatus).toBe(429);
    expect(parsed.title).toBe("PodDisruptionBudget 阻断驱逐 (429)");
    expect(parsed.retryable).toBe(true);
    expect(parsed.actionHint).toBe("diagnose");

    const pdbText = parseK8sError(
      new Error("ops-daemon POST /api/k8s/clusters/c1/actions failed: HTTP 429 - blocked by PDB"),
    );
    expect(pdbText.code).toBe("PDB_BLOCKED");
    expect(pdbText.httpStatus).toBe(429);
  });

  it("detects TimeoutError / aborted due to timeout without NAVIS_K8S_ERR", () => {
    const err = new Error(
      "Error invoking remote method '$eipc_message$xyz': TimeoutError: The operation was aborted due to timeout",
    );
    const parsed = parseK8sError(err);

    expect(parsed.code).toBe("TIMEOUT");
    expect(parsed.httpStatus).toBe(504);
    expect(parsed.title).toBe("操作超时");
    expect(parsed.retryable).toBe(true);
    expect(parsed.actionHint).toBe("retry");
    expect(parsed.rawMessage).toBe(
      "TimeoutError: The operation was aborted due to timeout",
    );
  });

  it("detects ops-daemon is not connected without NAVIS_K8S_ERR", () => {
    const err = new Error(
      "Error invoking remote method '$eipc_message$xyz': Error: ops-daemon is not connected",
    );
    const parsed = parseK8sError(err);

    expect(parsed.code).toBe("DAEMON_DISCONNECTED");
    expect(parsed.title).toBe("本地守护进程未连接");
    expect(parsed.retryable).toBe(true);
    expect(parsed.actionHint).toBe("reconnect");
    expect(parsed.rawMessage).toBe("ops-daemon is not connected");
  });

  it("falls back to HTTP status detection when structured tag is absent", () => {
    const cases: Array<[string, string, number]> = [
      ["ops-daemon GET /api/k8s/clusters/c1/overview failed: HTTP 403 - rbac denied", "FORBIDDEN", 403],
      ["ops-daemon POST /api/k8s/clusters/c1/actions failed: HTTP 404 - pod missing", "NOT_FOUND", 404],
      ["ops-daemon POST /api/k8s/clusters/c1/apply failed: HTTP 409 - conflict", "CONFLICT", 409],
      ["ops-daemon POST /api/k8s/clusters/c1/apply failed: HTTP 422 - invalid yaml", "INVALID", 422],
      ["ops-daemon GET /api/k8s/clusters/c1/overview failed: HTTP 503 - offline", "CLUSTER_OFFLINE", 503],
      ["ops-daemon POST /api/k8s/clusters/c1/helm/install failed: HTTP 504 - gateway timeout", "TIMEOUT", 504],
    ];

    for (const [msg, expectedCode, expectedStatus] of cases) {
      const parsed = parseK8sError(new Error(msg));
      expect(parsed.code).toBe(expectedCode);
      expect(parsed.httpStatus).toBe(expectedStatus);
    }
  });

  it("handles unknown and malformed error values gracefully", () => {
    const fromNull = parseK8sError(null);
    expect(fromNull.code).toBe("INTERNAL");
    expect(fromNull.title).toBe("操作执行失败");
    expect(fromNull.rawMessage).toBe("未知错误");

    const fromBadJson = parseK8sError("NAVIS_K8S_ERR:{not-valid-json}");
    expect(fromBadJson.code).toBe("INTERNAL");
    expect(fromBadJson.actionHint).toBe("diagnose");
  });
});

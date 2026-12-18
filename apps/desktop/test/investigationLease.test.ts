import { describe, expect, it, vi } from "vitest";
import { OpsDaemonClient } from "../src/main/opsDaemonClient.js";

const options = {
  taskScope: "child",
  investigation: { clusterId: "dev", namespace: "orders", tools: ["k8s_get_events"] },
  ttlSeconds: 60,
};

function mockClient() {
  const client = new OpsDaemonClient("unused-investigation-test");
  const requestJson = vi.fn();
  Object.assign(client, { connected: true, addr: "127.0.0.1:3210", requestJson });
  return { client, requestJson };
}

describe.each(["model", "mcp"])("investigation %s leases", (kind) => {
  const model = kind === "model";
  const issue = (client: OpsDaemonClient, ttlSeconds = options.ttlSeconds) =>
    model
      ? client.issueLease("parent", "primary", "local", { ...options, ttlSeconds })
      : client.issueMcpLease("parent", "local", { ...options, ttlSeconds });

  it("requires a finite read-only scope and matching daemon confirmation", async () => {
    const { client, requestJson } = mockClient();
    for (const ttl of [0, 0.5, 901, NaN]) expect(await issue(client, ttl)).toBeNull();
    expect(requestJson).not.toHaveBeenCalled();
    requestJson.mockResolvedValueOnce({
      token: "scoped",
      investigationVersion: 1,
      readOnly: true,
      workspaceSessionId: "parent",
      taskScope: "child",
      profileId: model ? "primary" : undefined,
      expiresAt: new Date(Date.now() + 59_000).toISOString(),
    });
    expect(await issue(client)).toMatchObject(model ? { leaseToken: "scoped" } : { token: "scoped" });
    expect(requestJson).toHaveBeenCalledWith("POST", model ? "/api/leases" : "/api/mcp-leases",
      expect.objectContaining({ ...options, sessionId: "parent", readOnly: true }));
  });

  it("revokes older or inconsistent daemon responses before yielding any token", async () => {
    for (const override of [
      { investigationVersion: undefined }, { investigationVersion: 2 },
      { readOnly: false }, { taskScope: "other" }, { workspaceSessionId: "other" },
      { expiresAt: undefined }, { expiresAt: new Date(0).toISOString() },
      { expiresAt: new Date(Date.now() + 90_000).toISOString() },
    ]) {
      const { client, requestJson } = mockClient();
      requestJson.mockResolvedValueOnce({
        token: "unconfirmed", investigationVersion: 1, readOnly: true,
        taskScope: "child", workspaceSessionId: "parent", profileId: model ? "primary" : undefined,
        expiresAt: new Date(Date.now() + 59_000).toISOString(), ...override,
      }).mockResolvedValueOnce({ revoked: true });
      expect(await issue(client)).toBeNull();
      expect(requestJson).toHaveBeenLastCalledWith("DELETE", "/api/leases/unconfirmed");
    }
  });
});

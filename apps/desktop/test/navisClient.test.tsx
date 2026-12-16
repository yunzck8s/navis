import { afterEach, describe, expect, it, vi } from "vitest";
import { EIPC_CHANNELS } from "@navis/ipc-contract";
import { getNavisApi } from "../src/renderer/src/lib/navisClient";

describe("getNavisApi preload fallback parity", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("exposes a callable method for every EIPC channel when window.navis is missing", () => {
    vi.stubGlobal("window", {});
    const api = getNavisApi();

    for (const [namespace, methods] of Object.entries(EIPC_CHANNELS)) {
      const nsObj = api[namespace as keyof typeof EIPC_CHANNELS] as Record<
        string,
        unknown
      >;
      expect(nsObj, `missing namespace ${namespace}`).toBeDefined();
      for (const methodName of Object.keys(methods)) {
        expect(
          typeof nsObj[methodName],
          `expected ${namespace}.${methodName} to be a function`,
        ).toBe("function");
      }
    }
  });

  it("fills missing methods on a stale partial preload bridge without throwing", async () => {
    const staleListProfiles = vi.fn(async () => []);
    vi.stubGlobal("window", {
      navis: {
        models: {
          listProfiles: staleListProfiles,
        },
      },
    });

    const api = getNavisApi();
    await api.models.listProfiles();
    expect(staleListProfiles).toHaveBeenCalledTimes(1);

    const agentConfig = await api.models.getAgentConfig();
    expect(agentConfig).toEqual({
      subagentDefault: { followMain: true },
      enableRoleOverrides: false,
      roleOverrides: {},
    });

    const fetchRes = await api.models.fetchModels({
      baseUrl: "https://api.example.com",
      protocol: "anthropic",
    });
    expect(fetchRes.ok).toBe(false);
    expect(fetchRes.source).toBe("error");

    const gatewayStatus = await api.models.getGatewayStatus();
    expect(gatewayStatus).toEqual({ opsDaemonConnected: false });

    const compactRes = await api.cowork.compactSession({ sessionId: "sess-1" });
    expect(compactRes).toMatchObject({
      ok: false,
      compacted: false,
      beforeTokens: 0,
      afterTokens: 0,
    });
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  createApprovalExtensionHandle, createNavisApprovalExtension, InMemoryApprovalWaiter,
} from "../src/workers/pi/navisApprovalExtension.js";
import { approvalScope, evaluateToolRisk } from "../src/workers/pi/toolRiskPolicy.js";

describe("local risk rules for read-only investigations", () => {
  it("refuses credential reads even with an exact prior approval and bypass mode", () => {
    for (const [name, input] of [
      ["read_file", { file_path: "C:\\a\\.env.production" }],
      ["read", { path: "/home/user/.kube/config" }],
      ["grep", { path: "/workspace/.git-credentials" }],
      ["bash", { command: "Get-Content \"C:\\User\\.ssh\\id_ed25519\"" }],
      ["bash", { command: "cat '.en'v" }],
      ["bash", { command: "cat ~/.aws/'credentials'" }],
      ["bash", { command: "kubectl -n prod get secret registry" }],
      ["bash", { command: "kubectl config view --raw" }],
      ["bash", { command: "cat /proc/self/environ" }],
    ] as const) {
      for (const permissionMode of ["ask", "auto", "bypass"] as const) {
        expect(evaluateToolRisk(name, input, {
          permissionMode, alwaysAllowedTools: new Set([approvalScope(name, input)]),
        }), JSON.stringify(input)).toMatchObject({ blocked: true, ruleId: "credential.read" });
      }
    }
  });

  it("recognizes destructive variants and preserves benign diagnostics", () => {
    for (const command of ["r'm' -rf reports", "Clear-Content report", "git reset '--hard'", "ri -Recurse out"]) {
      const input = { command };
      expect(evaluateToolRisk("bash", input, {
        permissionMode: "auto", alwaysAllowedTools: new Set([approvalScope("bash", input)]),
      }), command).toMatchObject({ needsApproval: true, riskLevel: "destructive", ruleId: "shell.destructive" });
    }
    for (const command of ["ls -la", "cat docs/README.md", "kubectl get pods -n prod", "git status"]) {
      expect(evaluateToolRisk("bash", { command }, { permissionMode: "auto" }), command)
        .toMatchObject({ needsApproval: false, riskLevel: "low" });
    }
  });

  it("rejects credential edits inside the same Channel B approval and never mutates input", async () => {
    const handle = createApprovalExtensionHandle();
    const gen = handle.beginLoadCycle();
    const opened = vi.fn();
    const waiter = new InMemoryApprovalWaiter({ onOpened: opened });
    const deps = {
      sessionId: "s", readOnlySession: false, approvalHandle: handle,
      getExpectedLoadGeneration: () => gen, trustedReadOnlyExternalMcpTools: new Set<string>(),
      getPolicyContext: () => ({ permissionMode: "ask" as const }), getToolAnnotations: () => undefined,
      validateToolInputSchema: (_: string, input: unknown) => ({ ok: true as const, value: input as Record<string, unknown> }),
      validateToolPolicyBounds: () => ({ ok: true as const }), approvalWaiter: waiter,
      alwaysAllowedTools: new Set<string>(), deniedToolCallIds: new Set<string>(), emitEvent: vi.fn(),
    };
    const ext = createNavisApprovalExtension(deps);
    let call!: (event: unknown, ctx: unknown) => Promise<unknown>;
    const factory = typeof ext === "function" ? ext : ext.factory;
    await factory({ on: (_: string, cb: typeof call) => { call = cb; } } as never);
    deps.readOnlySession = true;
    for (const toolName of ["evidence_read", "evidence_search"]) {
      await expect(call({ toolName, input: {} }, {})).resolves.toBeUndefined();
    }
    deps.readOnlySession = false;
    await expect(call({ toolName: "read", input: { path: ".env" } }, {})).resolves.toMatchObject({ block: true });
    expect(opened).not.toHaveBeenCalled();
    const input = { command: "npm test" };
    const pending = call({ toolName: "bash", input, toolCallId: "call" }, {});
    const { id, revision, confirmToken } = waiter.listPending()[0]!;
    const common = { approvalId: id, revision, confirmToken };
    const ackDecision = vi.fn();
    waiter.submitDecision(id, {
      ...common, action: "edit_and_approve", decision: "allow",
      updatedInput: { command: "cat .env" }, ackDecision,
    });
    waiter.submitDecision(id, { ...common, action: "reject", decision: "deny" });
    await expect(pending).resolves.toMatchObject({ block: true });
    expect(ackDecision).toHaveBeenCalledWith(expect.objectContaining({ ok: false, errorCode: "validation_error" }));
    expect(input.command).toBe("npm test");
    expect(opened).toHaveBeenCalledTimes(1);
    expect(waiter.listPending()).toEqual([]);
  });
});

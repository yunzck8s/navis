import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import {
  normalizeChannelBDecisionAtIpcBoundary,
  validateAndNormalizeChannelBDecisionAtIpcBoundary,
  validateCanonicalChannelBDecision,
} from "../src/shared/channelBApprovalValidation.js";
import {
  normalizeMcpApprovalDecidedEvent,
  OpsDaemonClient,
  type McpApprovalDecidedEvent,
} from "../src/main/opsDaemonClient.js";

const VALID_BASE = {
  approvalId: "apr-123",
  revision: 2,
  confirmToken: "tok-valid-rev2",
};

describe("Channel B approval shared validator (R06 + Round 5)", () => {
  describe("Round 5 counterexamples: missing/unknown decision on edit_and_approve & reconfirm", () => {
    it("rejects edit_and_approve when decision is missing or unknown", () => {
      const missingDecision = {
        ...VALID_BASE,
        action: "edit_and_approve",
        updatedInput: { path: "notes.md", content: "hello" },
      };
      const unknownDecision = {
        ...VALID_BASE,
        action: "edit_and_approve",
        decision: "bogus",
        updatedInput: { path: "notes.md", content: "hello" },
      };

      const resMissingWorker = validateCanonicalChannelBDecision(missingDecision, {
        expectedRevision: 2,
        expectedConfirmToken: "tok-valid-rev2",
      });
      expect(resMissingWorker.ok).toBe(false);
      if (!resMissingWorker.ok) {
        expect(resMissingWorker.errorCode).toBe("validation_error");
      }

      const resMissingIpc = validateAndNormalizeChannelBDecisionAtIpcBoundary(
        missingDecision,
        { expectedRevision: 2, expectedConfirmToken: "tok-valid-rev2" },
      );
      expect(resMissingIpc.ok).toBe(false);
      if (!resMissingIpc.ok) {
        expect(resMissingIpc.errorCode).toBe("validation_error");
      }

      const resUnknownWorker = validateCanonicalChannelBDecision(unknownDecision, {
        expectedRevision: 2,
        expectedConfirmToken: "tok-valid-rev2",
      });
      expect(resUnknownWorker.ok).toBe(false);
      if (!resUnknownWorker.ok) {
        expect(resUnknownWorker.errorCode).toBe("validation_error");
      }

      const resUnknownIpc = validateAndNormalizeChannelBDecisionAtIpcBoundary(
        unknownDecision,
        { expectedRevision: 2, expectedConfirmToken: "tok-valid-rev2" },
      );
      expect(resUnknownIpc.ok).toBe(false);
      if (!resUnknownIpc.ok) {
        expect(resUnknownIpc.errorCode).toBe("validation_error");
      }
    });

    it("rejects reconfirm when decision is missing or unknown", () => {
      const missingDecision = {
        ...VALID_BASE,
        action: "reconfirm",
      };
      const unknownDecision = {
        ...VALID_BASE,
        action: "reconfirm",
        decision: "bogus",
      };

      for (const candidate of [missingDecision, unknownDecision]) {
        const workerRes = validateCanonicalChannelBDecision(candidate, {
          expectedRevision: 2,
          expectedConfirmToken: "tok-valid-rev2",
          isReconfirmation: true,
        });
        expect(workerRes.ok).toBe(false);
        if (!workerRes.ok) {
          expect(workerRes.errorCode).toBe("validation_error");
        }

        const ipcRes = validateAndNormalizeChannelBDecisionAtIpcBoundary(
          candidate,
          {
            expectedRevision: 2,
            expectedConfirmToken: "tok-valid-rev2",
            isReconfirmation: true,
          },
        );
        expect(ipcRes.ok).toBe(false);
        if (!ipcRes.ok) {
          expect(ipcRes.errorCode).toBe("validation_error");
        }
      }
    });

    it("rejects approve and reject when decision is missing or unknown", () => {
      const badPayloads = [
        { ...VALID_BASE, action: "approve" },
        { ...VALID_BASE, action: "approve", decision: "bogus" },
        { ...VALID_BASE, action: "approve", decision: "deny" },
        { ...VALID_BASE, action: "reject" },
        { ...VALID_BASE, action: "reject", decision: "bogus" },
      ];
      for (const payload of badPayloads) {
        const res = validateCanonicalChannelBDecision(payload);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.errorCode).toBe("validation_error");
        }
      }
    });
  });

  describe("Round 4 counterexamples: contradictory decision vs allowAlways & un-normalized worker payloads", () => {
    it("rejects contradictory (decision='allow', allowAlways=true) and (decision='allow_always', allowAlways=false)", () => {
      const contra1 = {
        ...VALID_BASE,
        action: "approve",
        decision: "allow",
        allowAlways: true,
      };
      const contra2 = {
        ...VALID_BASE,
        action: "approve",
        decision: "allow_always",
        allowAlways: false,
      };
      const contraReject = {
        ...VALID_BASE,
        action: "reject",
        decision: "deny",
        allowAlways: true,
      };

      for (const payload of [contra1, contra2, contraReject]) {
        const norm = normalizeChannelBDecisionAtIpcBoundary(payload);
        expect(norm.ok).toBe(false);
        if (!norm.ok) {
          expect(norm.errorCode).toBe("validation_error");
        }

        const directWorker = validateCanonicalChannelBDecision(payload);
        expect(directWorker.ok).toBe(false);
        if (!directWorker.ok) {
          expect(directWorker.errorCode).toBe("validation_error");
        }
      }
    });

    it("rejects non-boolean allowAlways and un-normalized allowAlways passed directly to Worker", () => {
      const badType = normalizeChannelBDecisionAtIpcBoundary({
        ...VALID_BASE,
        action: "approve",
        allowAlways: "true",
      });
      expect(badType.ok).toBe(false);

      // Even non-contradictory allowAlways MUST be stripped at IPC boundary before reaching Worker
      const unnormalizedForWorker = validateCanonicalChannelBDecision({
        ...VALID_BASE,
        action: "approve",
        decision: "allow",
        allowAlways: false,
      });
      expect(unnormalizedForWorker.ok).toBe(false);
      if (!unnormalizedForWorker.ok) {
        expect(unnormalizedForWorker.errorCode).toBe("validation_error");
      }
    });

    it("normalizes consistent legacy allowAlways ONCE at Main IPC boundary and rejects allowAlways=true on edit_and_approve/reconfirm", () => {
      const legacyApprove = normalizeChannelBDecisionAtIpcBoundary({
        ...VALID_BASE,
        action: "approve",
        allowAlways: true,
      });
      expect(legacyApprove.ok).toBe(true);
      if (legacyApprove.ok) {
        expect(legacyApprove.payload.decision).toBe("allow_always");
        expect("allowAlways" in legacyApprove.payload).toBe(false);
        const canonical = validateCanonicalChannelBDecision(legacyApprove.payload);
        expect(canonical.ok).toBe(true);
        if (canonical.ok) {
          expect(canonical.value.action).toBe("approve");
          expect(canonical.value.decision).toBe("allow_always");
        }
      }

      // Legacy allowAlways=true on edit_and_approve or reconfirm must STILL fail canonical check
      const legacyEditAlways = validateAndNormalizeChannelBDecisionAtIpcBoundary({
        ...VALID_BASE,
        action: "edit_and_approve",
        allowAlways: true,
        updatedInput: { path: "a.txt" },
      });
      expect(legacyEditAlways.ok).toBe(false);
      if (!legacyEditAlways.ok) {
        expect(legacyEditAlways.errorCode).toBe("validation_error");
      }

      const legacyReconfirmAlways =
        validateAndNormalizeChannelBDecisionAtIpcBoundary(
          {
            ...VALID_BASE,
            action: "reconfirm",
            allowAlways: true,
          },
          { isReconfirmation: true },
        );
      expect(legacyReconfirmAlways.ok).toBe(false);
      if (!legacyReconfirmAlways.ok) {
        expect(legacyReconfirmAlways.errorCode).toBe("validation_error");
      }
    });
  });

  describe("Round 3 counterexamples: revision, confirmToken, action & cross-field guards", () => {
    it("rejects missing/empty/wrong confirmToken and missing/non-positive/stale revision", () => {
      const missingToken = validateCanonicalChannelBDecision({
        approvalId: "apr-123",
        revision: 2,
        action: "reconfirm",
        decision: "allow",
      });
      expect(missingToken.ok).toBe(false);
      if (!missingToken.ok) {
        expect(missingToken.errorCode).toBe("invalid_confirm_token");
      }

      const emptyToken = validateCanonicalChannelBDecision({
        approvalId: "apr-123",
        revision: 2,
        confirmToken: "   ",
        action: "approve",
        decision: "allow",
      });
      expect(emptyToken.ok).toBe(false);
      if (!emptyToken.ok) {
        expect(emptyToken.errorCode).toBe("invalid_confirm_token");
      }

      const wrongToken = validateCanonicalChannelBDecision(
        { ...VALID_BASE, confirmToken: "tok-forged", action: "reconfirm", decision: "allow" },
        { expectedRevision: 2, expectedConfirmToken: "tok-valid-rev2", isReconfirmation: true },
      );
      expect(wrongToken.ok).toBe(false);
      if (!wrongToken.ok) {
        expect(wrongToken.errorCode).toBe("invalid_confirm_token");
      }

      for (const badRev of [undefined, 0, -1, 1.5, Number.NaN, "2"]) {
        const res = validateCanonicalChannelBDecision({
          approvalId: "apr-123",
          revision: badRev,
          confirmToken: "tok-valid-rev2",
          action: "approve",
          decision: "allow",
        });
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.errorCode).toBe("validation_error");
        }
      }

      // Stale revision from View B carrying old token MUST report stale_revision
      const stale = validateCanonicalChannelBDecision(
        {
          approvalId: "apr-123",
          revision: 1,
          confirmToken: "tok-old-rev1",
          action: "approve",
          decision: "allow",
        },
        { expectedRevision: 2, expectedConfirmToken: "tok-valid-rev2", isReconfirmation: true },
      );
      expect(stale.ok).toBe(false);
      if (!stale.ok) {
        expect(stale.errorCode).toBe("stale_revision");
      }
    });

    it("rejects missing/unknown action, updatedInput on approve/reconfirm/reject, allow_always on edit/reconfirm, and state mismatches", () => {
      const missingAction = validateCanonicalChannelBDecision({
        ...VALID_BASE,
        decision: "allow",
      });
      expect(missingAction.ok).toBe(false);
      if (!missingAction.ok) {
        expect(missingAction.errorCode).toBe("invalid_action");
      }

      // approve carrying updatedInput + allow_always MUST reject
      const approveWithEdit = validateCanonicalChannelBDecision({
        ...VALID_BASE,
        action: "approve",
        decision: "allow_always",
        updatedInput: { command: "rm -rf /" },
      });
      expect(approveWithEdit.ok).toBe(false);
      if (!approveWithEdit.ok) {
        expect(approveWithEdit.errorCode).toBe("validation_error");
      }

      // reconfirm carrying updatedInput MUST reject
      const reconfirmWithEdit = validateCanonicalChannelBDecision(
        {
          ...VALID_BASE,
          action: "reconfirm",
          decision: "allow",
          updatedInput: { command: "echo hi" },
        },
        { isReconfirmation: true },
      );
      expect(reconfirmWithEdit.ok).toBe(false);
      if (!reconfirmWithEdit.ok) {
        expect(reconfirmWithEdit.errorCode).toBe("validation_error");
      }

      // edit_and_approve with allow_always or non-object updatedInput MUST reject
      for (const badEdit of [
        { ...VALID_BASE, action: "edit_and_approve", decision: "allow_always", updatedInput: { a: 1 } },
        { ...VALID_BASE, action: "edit_and_approve", decision: "allow" },
        { ...VALID_BASE, action: "edit_and_approve", decision: "allow", updatedInput: null },
        { ...VALID_BASE, action: "edit_and_approve", decision: "allow", updatedInput: ["not", "record"] },
      ]) {
        const res = validateCanonicalChannelBDecision(badEdit);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.errorCode).toBe("validation_error");
        }
      }

      // reconfirm with allow_always MUST reject
      const reconfirmAlways = validateCanonicalChannelBDecision(
        { ...VALID_BASE, action: "reconfirm", decision: "allow_always" },
        { isReconfirmation: true },
      );
      expect(reconfirmAlways.ok).toBe(false);
      if (!reconfirmAlways.ok) {
        expect(reconfirmAlways.errorCode).toBe("validation_error");
      }

      // State guards: approve during reconfirmation vs reconfirm outside reconfirmation
      const approveDuringReconfirm = validateCanonicalChannelBDecision(
        { ...VALID_BASE, action: "approve", decision: "allow" },
        { isReconfirmation: true },
      );
      expect(approveDuringReconfirm.ok).toBe(false);
      if (!approveDuringReconfirm.ok) {
        expect(approveDuringReconfirm.errorCode).toBe("reconfirm_required");
      }

      const reconfirmOutside = validateCanonicalChannelBDecision(
        { ...VALID_BASE, action: "reconfirm", decision: "allow" },
        { isReconfirmation: false },
      );
      expect(reconfirmOutside.ok).toBe(false);
      if (!reconfirmOutside.ok) {
        expect(reconfirmOutside.errorCode).toBe("validation_error");
      }

      // reject contradictions
      for (const badReject of [
        { ...VALID_BASE, action: "reject", decision: "allow" },
        { ...VALID_BASE, action: "reject", decision: "allow_always" },
        { ...VALID_BASE, action: "reject", decision: "deny", approved: true },
        { ...VALID_BASE, action: "reject", decision: "deny", updatedInput: { x: 1 } },
      ]) {
        const res = validateCanonicalChannelBDecision(badReject);
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.errorCode).toBe("validation_error");
        }
      }
    });
  });

  describe("Valid canonical actions", () => {
    it("accepts all four valid canonical actions cleanly", () => {
      const approveOnce = validateCanonicalChannelBDecision(
        { ...VALID_BASE, action: "approve", decision: "allow" },
        { expectedRevision: 2, expectedConfirmToken: "tok-valid-rev2", isReconfirmation: false },
      );
      expect(approveOnce.ok).toBe(true);

      const approveAlways = validateCanonicalChannelBDecision(
        { ...VALID_BASE, action: "approve", decision: "allow_always" },
        { expectedRevision: 2, expectedConfirmToken: "tok-valid-rev2", isReconfirmation: false },
      );
      expect(approveAlways.ok).toBe(true);

      const reconfirm = validateCanonicalChannelBDecision(
        { ...VALID_BASE, action: "reconfirm", decision: "allow" },
        { expectedRevision: 2, expectedConfirmToken: "tok-valid-rev2", isReconfirmation: true },
      );
      expect(reconfirm.ok).toBe(true);

      const editAndApprove = validateCanonicalChannelBDecision(
        {
          ...VALID_BASE,
          action: "edit_and_approve",
          decision: "allow",
          updatedInput: { path: "safe.txt", content: "updated" },
        },
        { expectedRevision: 2, expectedConfirmToken: "tok-valid-rev2" },
      );
      expect(editAndApprove.ok).toBe(true);

      const reject = validateCanonicalChannelBDecision(
        { ...VALID_BASE, action: "reject", decision: "deny", reason: "Not needed" },
        { expectedRevision: 2, expectedConfirmToken: "tok-valid-rev2" },
      );
      expect(reject.ok).toBe(true);
      if (reject.ok && reject.value.action === "reject") {
        expect(reject.value.reason).toBe("Not needed");
      }
    });
  });
});

describe("OpsDaemonClient Phase 0 helpers (R03 / R07)", () => {
  const tempDirs: string[] = [];
  const servers: http.Server[] = [];
  const clients: OpsDaemonClient[] = [];

  afterEach(async () => {
    for (const client of clients.splice(0)) {
      client.stop();
    }
    for (const srv of servers.splice(0)) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("normalizes Go approval.decided payloads across all four terminal outcomes", () => {
    const ts = "2026-12-17T10:00:00.000Z";
    expect(
      normalizeMcpApprovalDecidedEvent(
        {
          sessionId: "sess-1",
          payload: {
            id: "apr-1",
            status: "allow_always",
            invocationId: "inv-1",
            toolCallId: "call-1",
          },
        },
        ts,
      ),
    ).toEqual({
      approvalId: "apr-1",
      sessionId: "sess-1",
      outcome: "approved",
      invocationId: "inv-1",
      toolCallId: "call-1",
      timestamp: ts,
    });

    expect(
      normalizeMcpApprovalDecidedEvent(
        {
          payload: {
            approvalId: "apr-2",
            session_id: "sess-2",
            decision: "deny",
            invocation_id: "inv-2",
            tool_call_id: "call-2",
            decisionNote: "user denied",
          },
        },
        ts,
      ),
    ).toEqual({
      approvalId: "apr-2",
      sessionId: "sess-2",
      outcome: "rejected",
      invocationId: "inv-2",
      toolCallId: "call-2",
      reason: "user denied",
      timestamp: ts,
    });

    expect(
      normalizeMcpApprovalDecidedEvent(
        {
          sessionId: "sess-3",
          payload: { id: "apr-3", decision: "timeout", invocationId: "inv-3" },
        },
        ts,
      )?.outcome,
    ).toBe("timed_out");

    expect(
      normalizeMcpApprovalDecidedEvent(
        {
          sessionId: "sess-4",
          payload: { id: "apr-4", outcome: "cancelled", invocationId: "inv-4" },
        },
        ts,
      )?.outcome,
    ).toBe("cancelled");

    // Non-terminal or missing ID ignored fail-closed
    expect(
      normalizeMcpApprovalDecidedEvent(
        { payload: { id: "apr-5", status: "pending" } },
        ts,
      ),
    ).toBeNull();
  });

  it("calls registerSessionIdentity, issueLease/issueMcpLease (with taskScope & readOnly), cancelApprovalByInvocation, and delivers WS approval.decided events", async () => {
    const receivedRequests: Array<{
      method: string;
      url: string;
      body: Record<string, unknown>;
    }> = [];

    const server = http.createServer((req, res) => {
      let bodyText = "";
      req.on("data", (chunk) => {
        bodyText += String(chunk);
      });
      req.on("end", () => {
        const body = bodyText ? (JSON.parse(bodyText) as Record<string, unknown>) : {};
        receivedRequests.push({
          method: req.method ?? "",
          url: req.url ?? "",
          body,
        });

        res.setHeader("Content-Type", "application/json");
        if (req.url === "/api/sessions/identity") {
          res.end(
            JSON.stringify({
              id: body.id,
              workspaceDir: body.workspaceDir,
              readOnly: body.readOnly,
            }),
          );
          return;
        }
        if (req.url === "/api/leases") {
          res.end(JSON.stringify({ token: "lease-tok-1", proxyPath: "/proxy/p1" }));
          return;
        }
        if (req.url === "/api/mcp-leases") {
          res.end(JSON.stringify({ token: "mcp-tok-1", sessionId: body.sessionId }));
          return;
        }
        if (req.url === "/api/approvals/cancel-by-invocation") {
          res.end(
            JSON.stringify({
              cancelled: true,
              approvalId: "apr-99",
              status: "cancelled",
            }),
          );
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: "not found" }));
      });
    });
    servers.push(server);

    const wss = new WebSocketServer({ server, path: "/ws" });
    const wsConnected = new Promise<import("ws").WebSocket>((resolve) => {
      wss.once("connection", (socket) => resolve(socket));
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected TCP server address");
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "navis-ops-client-"));
    tempDirs.push(tmpDir);

    const callbackEvents: McpApprovalDecidedEvent[] = [];
    const listenerEvents: McpApprovalDecidedEvent[] = [];

    const client = new OpsDaemonClient(tmpDir, {
      onMcpApprovalDecided: (ev) => callbackEvents.push(ev),
    });
    clients.push(client);
    const unsub = client.onMcpApprovalDecided((ev) => listenerEvents.push(ev));

    // Attach client to local test server via internal connection fields
    const internal = client as unknown as {
      addr: string | null;
      connected: boolean;
      connectWebSocket: () => void;
    };
    internal.addr = `127.0.0.1:${address.port}`;
    internal.connected = true;
    internal.connectWebSocket();

    const serverSocket = await wsConnected;

    const identity = await client.registerSessionIdentity({
      id: "sess-root",
      workspaceDir: tmpDir,
      readOnly: true,
    });
    expect(identity).toEqual({
      id: "sess-root",
      workspaceDir: tmpDir,
      readOnly: true,
    });

    const lease = await client.issueLease("sess-root", "p1", "local", {
      taskScope: "sess-root:sub-explore",
      readOnly: true,
    });
    expect(lease?.leaseToken).toBe("lease-tok-1");

    const mcpLease = await client.issueMcpLease("sess-root", "local", {
      taskScope: "sess-root:sub-explore",
      readOnly: true,
    });
    expect(mcpLease?.token).toBe("mcp-tok-1");

    const cancelRes = await client.cancelApprovalByInvocation({
      taskScope: "sess-root:sub-explore",
      invocationId: "inv-xyz",
      token: "mcp-tok-1",
      reason: "user_stop",
    });
    expect(cancelRes).toEqual({
      cancelled: true,
      approvalId: "apr-99",
      status: "cancelled",
    });

    expect(receivedRequests).toEqual([
      {
        method: "POST",
        url: "/api/sessions/identity",
        body: { id: "sess-root", workspaceDir: tmpDir, readOnly: true },
      },
      {
        method: "POST",
        url: "/api/leases",
        body: {
          sessionId: "sess-root",
          profileId: "p1",
          taskScope: "sess-root:sub-explore",
          readOnly: true,
        },
      },
      {
        method: "POST",
        url: "/api/mcp-leases",
        body: {
          sessionId: "sess-root",
          taskScope: "sess-root:sub-explore",
          readOnly: true,
        },
      },
      {
        method: "POST",
        url: "/api/approvals/cancel-by-invocation",
        body: {
          taskScope: "sess-root:sub-explore",
          invocationId: "inv-xyz",
          token: "mcp-tok-1",
          reason: "user_stop",
        },
      },
    ]);

    const gotEvent = new Promise<void>((resolve) => {
      client.onMcpApprovalDecided(() => resolve());
    });
    serverSocket.send(
      JSON.stringify({
        type: "approval.decided",
        sessionId: "sess-root",
        timestamp: "2026-12-17T10:15:00.000Z",
        payload: {
          approvalId: "apr-99",
          outcome: "cancelled",
          invocationId: "inv-xyz",
          toolCallId: "call_1",
          taskScope: "sess-root:sub-explore",
        },
      }),
    );
    await gotEvent;

    expect(callbackEvents).toHaveLength(1);
    expect(listenerEvents).toHaveLength(1);
    expect(listenerEvents[0]).toEqual({
      approvalId: "apr-99",
      sessionId: "sess-root",
      outcome: "cancelled",
      invocationId: "inv-xyz",
      toolCallId: "call_1",
      taskScope: "sess-root:sub-explore",
      timestamp: "2026-12-17T10:15:00.000Z",
    });

    unsub();
    wss.close();
  });
});

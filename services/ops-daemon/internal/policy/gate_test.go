package policy

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

func newTestGate(t *testing.T) (*ApprovalGate, *store.Store, *eventbus.Bus) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "policy.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	bus := eventbus.New()
	gate := NewApprovalGate(st, bus, 5*time.Second)
	return gate, st, bus
}

func waitForApprovalEvent(t *testing.T, evCh <-chan eventbus.Event) eventbus.Event {
	t.Helper()
	deadline := time.NewTimer(2 * time.Second)
	defer deadline.Stop()
	for {
		select {
		case ev := <-evCh:
			if ev.Type == eventbus.EventApprovalRequested {
				return ev
			}
		case <-deadline.C:
			t.Fatal("timed out waiting for approval.requested event")
		}
	}
}

func TestApprovalGateReadOnlyAutoAllows(t *testing.T) {
	gate, st, bus := newTestGate(t)
	gate.RegisterTool("k8s_list_resources", RiskReadOnly)

	evCh, unsub := bus.Subscribe(16)
	defer unsub()

	called := false
	out, err := gate.Execute(context.Background(), "sess-ro", "k8s_list_resources", "List pods", map[string]string{"clusterId": "c1"}, func(ctx context.Context) (string, error) {
		called = true
		return "ok", nil
	})
	if err != nil || out != "ok" || !called {
		t.Fatalf("Execute failed: out=%q err=%v called=%v", out, err, called)
	}

	pending, err := st.ListApprovals(context.Background(), "pending")
	if err != nil || len(pending) != 0 {
		t.Fatalf("expected 0 pending approvals, got len=%d err=%v", len(pending), err)
	}

	// Ensure no approval.requested was emitted.
	select {
	case ev := <-evCh:
		if ev.Type == eventbus.EventApprovalRequested {
			t.Fatalf("unexpected approval.requested for read_only tool: %+v", ev)
		}
	default:
	}

	logs, err := st.ListAuditLogs(context.Background(), "sess-ro", 10)
	if err != nil || len(logs) != 1 || logs[0].Decision != "auto_allow" {
		t.Fatalf("expected auto_allow audit log, got %+v err=%v", logs, err)
	}
}

func TestApprovalGateMutatingDiffPreviewAndAllowAlways(t *testing.T) {
	gate, st, bus := newTestGate(t)
	gate.RegisterTool("k8s_apply_yaml_diff", RiskMutating)

	evCh, unsub := bus.Subscribe(16)
	defer unsub()

	type execRes struct {
		out string
		err error
	}
	resCh := make(chan execRes, 1)
	meta := ApprovalMeta{
		Title:       "Apply Deployment nginx",
		Summary:     "Scale nginx replicas 1 -> 3",
		DiffPreview: "--- live\n+++ proposed\n-replicas: 1\n+replicas: 3",
		ClusterID:   "cls-prod",
	}

	go func() {
		out, err := gate.ExecuteWithMeta(context.Background(), "sess-mut", "k8s_apply_yaml_diff", meta, map[string]string{"namespace": "default"}, func(ctx context.Context) (string, error) {
			return "applied", nil
		})
		resCh <- execRes{out: out, err: err}
	}()

	ev := waitForApprovalEvent(t, evCh)
	payloadJSON, err := json.Marshal(ev.Payload)
	if err != nil {
		t.Fatalf("marshal payload: %v", err)
	}
	var payloadMap map[string]any
	if err := json.Unmarshal(payloadJSON, &payloadMap); err != nil {
		t.Fatalf("unmarshal payload: %v", err)
	}
	if payloadMap["title"] != meta.Title {
		t.Fatalf("payload title = %v, want %q", payloadMap["title"], meta.Title)
	}
	if payloadMap["diffPreview"] != meta.DiffPreview {
		t.Fatalf("payload diffPreview = %v, want %q", payloadMap["diffPreview"], meta.DiffPreview)
	}
	if payloadMap["clusterId"] != meta.ClusterID {
		t.Fatalf("payload clusterId = %v, want %q", payloadMap["clusterId"], meta.ClusterID)
	}

	approvalID, _ := payloadMap["id"].(string)
	persisted, err := st.GetApproval(context.Background(), approvalID)
	if err != nil {
		t.Fatalf("GetApproval: %v", err)
	}
	if persisted.Title != meta.Title || persisted.DiffPreview != meta.DiffPreview || persisted.ClusterID != meta.ClusterID {
		t.Fatalf("persisted approval missing metadata: %+v", persisted)
	}

	if _, err := gate.Decide(context.Background(), approvalID, DecisionAllowAlways, "approved for session"); err != nil {
		t.Fatalf("Decide allow_always: %v", err)
	}

	res := <-resCh
	if res.err != nil || res.out != "applied" {
		t.Fatalf("first mutating call failed: %+v", res)
	}

	// Second call in same session must honor allow_always without prompting.
	out2, err := gate.ExecuteWithMeta(context.Background(), "sess-mut", "k8s_apply_yaml_diff", meta, map[string]string{"namespace": "default"}, func(ctx context.Context) (string, error) {
		return "applied-again", nil
	})
	if err != nil || out2 != "applied-again" {
		t.Fatalf("second mutating call should auto-allow via allow_always: out=%q err=%v", out2, err)
	}
}

func TestApprovalGateDestructiveRejectsAllowAlwaysBypass(t *testing.T) {
	gate, _, bus := newTestGate(t)
	gate.RegisterTool("k8s_delete_resource", RiskDestructive)

	evCh, unsub := bus.Subscribe(16)
	defer unsub()

	// Seed allowAlways directly to prove RiskDestructive refuses bypass even if cached.
	gate.mu.Lock()
	gate.allowAlways["sess-dest:k8s_delete_resource"] = true
	gate.mu.Unlock()

	type execRes struct {
		out string
		err error
	}
	resCh := make(chan execRes, 1)
	meta := ApprovalMeta{
		Title:     "Delete Pod api-0",
		Summary:   "Delete pod default/api-0",
		ClusterID: "cls-prod",
	}

	go func() {
		out, err := gate.ExecuteWithMeta(context.Background(), "sess-dest", "k8s_delete_resource", meta, map[string]string{"name": "api-0"}, func(ctx context.Context) (string, error) {
			return "deleted", nil
		})
		resCh <- execRes{out: out, err: err}
	}()

	ev := waitForApprovalEvent(t, evCh)
	rec, ok := ev.Payload.(store.Approval)
	if !ok {
		t.Fatalf("expected store.Approval payload, got %T", ev.Payload)
	}

	// Attempting to decide with allow_always must be strictly rejected.
	if _, err := gate.Decide(context.Background(), rec.ID, DecisionAllowAlways, "try bypass"); !errors.Is(err, ErrAllowAlwaysDisallowed) {
		t.Fatalf("expected ErrAllowAlwaysDisallowed, got %v", err)
	}

	// Single allow unblocks the first call.
	if _, err := gate.Decide(context.Background(), rec.ID, DecisionAllow, "single allow"); err != nil {
		t.Fatalf("Decide allow: %v", err)
	}
	res := <-resCh
	if res.err != nil || res.out != "deleted" {
		t.Fatalf("first destructive call failed: %+v", res)
	}

	// Second destructive call in the same session must still require human approval (deny it to verify).
	resCh2 := make(chan execRes, 1)
	go func() {
		out, err := gate.ExecuteWithMeta(context.Background(), "sess-dest", "k8s_delete_resource", meta, map[string]string{"name": "api-1"}, func(ctx context.Context) (string, error) {
			return "should-not-run", nil
		})
		resCh2 <- execRes{out: out, err: err}
	}()

	ev2 := waitForApprovalEvent(t, evCh)
	rec2 := ev2.Payload.(store.Approval)
	if _, err := gate.Decide(context.Background(), rec2.ID, DecisionDeny, "not safe"); err != nil {
		t.Fatalf("Decide deny: %v", err)
	}
	res2 := <-resCh2
	if !errors.Is(res2.err, ErrApprovalDenied) {
		t.Fatalf("expected ErrApprovalDenied on denied second call, got %+v", res2)
	}
}

func waitForDecidedEvent(t *testing.T, evCh <-chan eventbus.Event) ApprovalDecidedPayload {
	t.Helper()
	deadline := time.NewTimer(2 * time.Second)
	defer deadline.Stop()
	for {
		select {
		case ev := <-evCh:
			if ev.Type == eventbus.EventApprovalDecided {
				p, ok := ev.Payload.(ApprovalDecidedPayload)
				if !ok {
					t.Fatalf("expected ApprovalDecidedPayload, got %T", ev.Payload)
				}
				return p
			}
		case <-deadline.C:
			t.Fatal("timed out waiting for approval.decided event")
		}
	}
}

func TestR02CrossTargetCacheIsolationProdAndMetadataLookupFailClosed(t *testing.T) {
	gate, _, bus := newTestGate(t)
	gate.RegisterTool("k8s_scale", RiskMutating)

	classifierErr := errors.New("cluster metadata store down")
	gate.SetProdTargetClassifier(func(_ context.Context, targetScope string) (bool, error) {
		switch targetScope {
		case "k8s:dev-a", "k8s:dev-b":
			return false, nil
		case "k8s:prod-1":
			return true, nil
		default:
			return false, classifierErr
		}
	})

	evCh, unsub := bus.Subscribe(64)
	defer unsub()

	// 1. Dev-A: prompts, user chooses allow_always.
	resCh := make(chan error, 1)
	go func() {
		_, err := gate.ExecuteWithMeta(context.Background(), "sess-r02", "k8s_scale", ApprovalMeta{
			ClusterID:   "dev-a",
			TargetScope: "k8s:dev-a",
		}, map[string]any{"replicas": 3}, func(context.Context) (string, error) { return "scaled-a1", nil })
		resCh <- err
	}()
	evA := waitForApprovalEvent(t, evCh)
	recA := evA.Payload.(store.Approval)
	if recA.IsProdTarget || recA.EnvUnverified || recA.RiskLevel != RiskMutating {
		t.Fatalf("unexpected dev-a approval: %+v", recA)
	}
	if _, err := gate.Decide(context.Background(), recA.ID, DecisionAllowAlways, "ok for dev-a"); err != nil {
		t.Fatalf("Decide allow_always dev-a: %v", err)
	}
	if err := <-resCh; err != nil {
		t.Fatalf("dev-a call #1 failed: %v", err)
	}

	// 2. Dev-A #2: auto-allows from cache (0 prompt).
	if out, err := gate.ExecuteWithMeta(context.Background(), "sess-r02", "k8s_scale", ApprovalMeta{
		ClusterID:   "dev-a",
		TargetScope: "k8s:dev-a",
	}, map[string]any{"replicas": 4}, func(context.Context) (string, error) { return "scaled-a2", nil }); err != nil || out != "scaled-a2" {
		t.Fatalf("dev-a #2 should auto-allow: out=%q err=%v", out, err)
	}

	// 3. Dev-B (same session, different cluster): MUST prompt!
	resB := make(chan error, 1)
	go func() {
		_, err := gate.ExecuteWithMeta(context.Background(), "sess-r02", "k8s_scale", ApprovalMeta{
			ClusterID:   "dev-b",
			TargetScope: "k8s:dev-b",
		}, map[string]any{"replicas": 2}, func(context.Context) (string, error) { return "scaled-b", nil })
		resB <- err
	}()
	evB := waitForApprovalEvent(t, evCh)
	recB := evB.Payload.(store.Approval)
	if recB.TargetScope != "k8s:dev-b" {
		t.Fatalf("expected prompt for k8s:dev-b, got %+v", recB)
	}
	if _, err := gate.Decide(context.Background(), recB.ID, DecisionAllow, "once on dev-b"); err != nil {
		t.Fatalf("Decide allow dev-b: %v", err)
	}
	if err := <-resB; err != nil {
		t.Fatalf("dev-b call failed: %v", err)
	}

	// 4. PROD call #1: MUST prompt, elevated to RiskDestructive, and REJECT allow_always!
	resP1 := make(chan error, 1)
	go func() {
		_, err := gate.ExecuteWithMeta(context.Background(), "sess-r02", "k8s_scale", ApprovalMeta{
			ClusterID:   "prod-1",
			TargetScope: "k8s:prod-1",
		}, map[string]any{"replicas": 5}, func(context.Context) (string, error) { return "scaled-prod-1", nil })
		resP1 <- err
	}()
	evP1 := waitForApprovalEvent(t, evCh)
	recP1 := evP1.Payload.(store.Approval)
	if !recP1.IsProdTarget || recP1.RiskLevel != RiskDestructive {
		t.Fatalf("PROD approval must have IsProdTarget=true & RiskDestructive, got %+v", recP1)
	}
	if _, err := gate.Decide(context.Background(), recP1.ID, DecisionAllowAlways, "try prod always"); !errors.Is(err, ErrAllowAlwaysDisallowed) {
		t.Fatalf("expected ErrAllowAlwaysDisallowed on PROD, got %v", err)
	}
	if _, err := gate.Decide(context.Background(), recP1.ID, DecisionAllow, "prod allow once"); err != nil {
		t.Fatalf("Decide allow prod #1: %v", err)
	}
	if err := <-resP1; err != nil {
		t.Fatalf("prod call #1 failed: %v", err)
	}

	// 5. PROD call #2: MUST prompt again even if cache was manually poisoned!
	gate.mu.Lock()
	gate.allowAlways["sess-r02:k8s:prod-1:k8s_scale"] = true
	gate.mu.Unlock()
	resP2 := make(chan error, 1)
	go func() {
		_, err := gate.ExecuteWithMeta(context.Background(), "sess-r02", "k8s_scale", ApprovalMeta{
			ClusterID:   "prod-1",
			TargetScope: "k8s:prod-1",
		}, map[string]any{"replicas": 6}, func(context.Context) (string, error) { return "scaled-prod-2", nil })
		resP2 <- err
	}()
	evP2 := waitForApprovalEvent(t, evCh)
	recP2 := evP2.Payload.(store.Approval)
	if _, err := gate.Decide(context.Background(), recP2.ID, DecisionDeny, "stop"); err != nil {
		t.Fatalf("Decide deny prod #2: %v", err)
	}
	if err := <-resP2; !errors.Is(err, ErrApprovalDenied) {
		t.Fatalf("expected ErrApprovalDenied on prod #2, got %v", err)
	}

	// 6. Metadata lookup failure (unknown-cluster): FAIL-CLOSED! Disables reading AND writing allow_always!
	gate.mu.Lock()
	gate.allowAlways["sess-r02:k8s:unknown-c:k8s_scale"] = true
	gate.mu.Unlock()
	resU := make(chan error, 1)
	go func() {
		_, err := gate.ExecuteWithMeta(context.Background(), "sess-r02", "k8s_scale", ApprovalMeta{
			ClusterID:   "unknown-c",
			TargetScope: "k8s:unknown-c",
		}, map[string]any{"replicas": 2}, func(context.Context) (string, error) { return "scaled-u", nil })
		resU <- err
	}()
	evU := waitForApprovalEvent(t, evCh)
	recU := evU.Payload.(store.Approval)
	if !recU.EnvUnverified {
		t.Fatalf("expected EnvUnverified=true on metadata lookup failure, got %+v", recU)
	}
	if _, err := gate.Decide(context.Background(), recU.ID, DecisionAllowAlways, "try unverified always"); !errors.Is(err, ErrAllowAlwaysDisallowed) {
		t.Fatalf("expected ErrAllowAlwaysDisallowed on unverified target, got %v", err)
	}
	if _, err := gate.Decide(context.Background(), recU.ID, DecisionAllow, "explicit allow once"); err != nil {
		t.Fatalf("Decide allow unverified: %v", err)
	}
	if err := <-resU; err != nil {
		t.Fatalf("unverified call failed: %v", err)
	}
}

func TestR03ReadOnlyContextHardBlocksNonReadOnlyWithoutApprovalCard(t *testing.T) {
	gate, st, bus := newTestGate(t)
	gate.RegisterTool("k8s_scale", RiskMutating)
	gate.RegisterTool("ssh_sftp_read_text", RiskReadOnly)

	evCh, unsub := bus.Subscribe(16)
	defer unsub()

	roCtx := WithSessionContext(context.Background(), "sess-ro-parent", "sess-ro-parent:explore", true)

	// 1. Safe read-only succeeds.
	called := false
	if _, err := gate.ExecuteWithMeta(roCtx, "sess-ro-parent", "ssh_sftp_read_text", ApprovalMeta{TargetScope: "ssh:dev-1"}, nil, func(context.Context) (string, error) {
		called = true
		return "ok", nil
	}); err != nil || !called {
		t.Fatalf("safe read-only should succeed in read-only ctx: err=%v called=%v", err, called)
	}

	// 2. Runtime-escalated sensitive read (RiskOverride: RiskMutating) MUST fail with ErrReadOnlySessionBlocked, 0 exec, 0 approval card!
	called = false
	_, err := gate.ExecuteWithMeta(roCtx, "sess-ro-parent", "ssh_sftp_read_text", ApprovalMeta{
		TargetScope:  "ssh:dev-1",
		RiskOverride: RiskMutating,
	}, nil, func(context.Context) (string, error) {
		called = true
		return "LEAKED", nil
	})
	if !errors.Is(err, ErrReadOnlySessionBlocked) || called {
		t.Fatalf("expected ErrReadOnlySessionBlocked with 0 exec, got err=%v called=%v", err, called)
	}

	// 3. Mutating tool also hard-blocked with 0 approval records and 0 approval.requested events.
	_, err = gate.ExecuteWithMeta(roCtx, "sess-ro-parent", "k8s_scale", ApprovalMeta{TargetScope: "k8s:dev-a"}, nil, func(context.Context) (string, error) {
		called = true
		return "MUTATED", nil
	})
	if !errors.Is(err, ErrReadOnlySessionBlocked) || called {
		t.Fatalf("expected ErrReadOnlySessionBlocked for k8s_scale, got err=%v called=%v", err, called)
	}

	pending, _ := st.ListApprovals(context.Background(), "")
	if len(pending) != 0 {
		t.Fatalf("expected 0 approval records for read-only blocked calls, got %d", len(pending))
	}
	for {
		select {
		case ev := <-evCh:
			if ev.Type == eventbus.EventApprovalRequested {
				t.Fatalf("unexpected approval.requested event for read-only session: %+v", ev)
			}
		default:
			goto doneDrain
		}
	}
doneDrain:
	logs, _ := st.ListAuditLogs(context.Background(), "sess-ro-parent", 10)
	deniedCount := 0
	for _, l := range logs {
		if l.Decision == DecisionDeniedReadOnly {
			deniedCount++
		}
	}
	if deniedCount != 2 {
		t.Fatalf("expected 2 denied_readonly audit logs, got %d (%+v)", deniedCount, logs)
	}
}

func TestR07InvocationIsolationDuplicateRejectionLateCancelAndStopApproveRace(t *testing.T) {
	gate, _, bus := newTestGate(t)
	gate.RegisterTool("k8s_scale", RiskMutating)

	evCh, unsub := bus.Subscribe(128)
	defer unsub()

	// 1. Two concurrent approvals with IDENTICAL model toolCallId ("call_1") under different invocationIds & taskScopes.
	ctxA := WithInvocationMeta(WithSessionContext(context.Background(), "sess-1", "sess-1:sub-A", false), "inv-A-1", "call_1")
	ctxB := WithInvocationMeta(WithSessionContext(context.Background(), "sess-1", "sess-1:sub-B", false), "inv-B-1", "call_1")

	execA, execB := 0, 0
	errACh := make(chan error, 1)
	errBCh := make(chan error, 1)

	go func() {
		_, err := gate.ExecuteWithMeta(ctxA, "sess-1", "k8s_scale", ApprovalMeta{TargetScope: "k8s:dev-a"}, nil, func(context.Context) (string, error) {
			execA++
			return "ran-A", nil
		})
		errACh <- err
	}()
	aprA := waitForApprovalEvent(t, evCh).Payload.(store.Approval)

	go func() {
		_, err := gate.ExecuteWithMeta(ctxB, "sess-1", "k8s_scale", ApprovalMeta{TargetScope: "k8s:dev-a"}, nil, func(context.Context) (string, error) {
			execB++
			return "ran-B", nil
		})
		errBCh <- err
	}()
	aprB := waitForApprovalEvent(t, evCh).Payload.(store.Approval)

	if aprA.InvocationID != "inv-A-1" || aprA.ToolCallID != "call_1" || aprB.InvocationID != "inv-B-1" || aprB.ToolCallID != "call_1" {
		t.Fatalf("approval correlation metadata mismatch: A=%+v B=%+v", aprA, aprB)
	}

	// 2. Duplicate active (taskScope, invocationId) MUST be rejected immediately with ErrDuplicateInvocationID without overwriting A!
	_, dupErr := gate.ExecuteWithMeta(ctxA, "sess-1", "k8s_scale", ApprovalMeta{TargetScope: "k8s:dev-a"}, nil, func(context.Context) (string, error) {
		t.Error("duplicate invocation must never execute")
		return "", nil
	})
	if !errors.Is(dupErr, ErrDuplicateInvocationID) {
		t.Fatalf("expected ErrDuplicateInvocationID, got %v", dupErr)
	}

	// 3. Cancel A by (taskScopeA, inv-A-1): A exits with 0 execution and 1 cancelled broadcast; B stays pending!
	cancelled, cancelledID, err := gate.CancelByInvocation(context.Background(), "sess-1:sub-A", "inv-A-1", "user stopped sub-A")
	if err != nil || !cancelled || cancelledID != aprA.ID {
		t.Fatalf("CancelByInvocation(A) = (%v, %q, %v), want (true, %q, nil)", cancelled, cancelledID, err, aprA.ID)
	}
	if err := <-errACh; !errors.Is(err, ErrApprovalCancelled) {
		t.Fatalf("expected ErrApprovalCancelled for A, got %v", err)
	}
	if execA != 0 {
		t.Fatalf("cancelled task A must have 0 executions, got %d", execA)
	}
	decA := waitForDecidedEvent(t, evCh)
	if decA.ApprovalID != aprA.ID || decA.InvocationID != "inv-A-1" || decA.ToolCallID != "call_1" || decA.Outcome != OutcomeCancelled {
		t.Fatalf("unexpected cancelled broadcast for A: %+v", decA)
	}

	// B is still pending -> approve B -> executes strictly once!
	if _, err := gate.Decide(context.Background(), aprB.ID, DecisionAllow, "ok B"); err != nil {
		t.Fatalf("Decide allow B failed: %v", err)
	}
	if err := <-errBCh; err != nil {
		t.Fatalf("task B execution failed: %v", err)
	}
	if execB != 1 {
		t.Fatalf("approved task B must execute exactly once, got %d", execB)
	}
	decB := waitForDecidedEvent(t, evCh)
	if decB.ApprovalID != aprB.ID || decB.InvocationID != "inv-B-1" || decB.ToolCallID != "call_1" || decB.Outcome != OutcomeApproved {
		t.Fatalf("unexpected approved broadcast for B: %+v", decB)
	}

	// 4. Next call on sub-A with SAME toolCallId="call_1" but NEW invocationId="inv-A-2": late cancel for "inv-A-1" has ZERO effect!
	ctxA2 := WithInvocationMeta(WithSessionContext(context.Background(), "sess-1", "sess-1:sub-A", false), "inv-A-2", "call_1")
	errA2Ch := make(chan error, 1)
	go func() {
		_, err := gate.ExecuteWithMeta(ctxA2, "sess-1", "k8s_scale", ApprovalMeta{TargetScope: "k8s:dev-a"}, nil, func(context.Context) (string, error) {
			execA++
			return "ran-A2", nil
		})
		errA2Ch <- err
	}()
	aprA2 := waitForApprovalEvent(t, evCh).Payload.(store.Approval)

	lateCancelled, _, _ := gate.CancelByInvocation(context.Background(), "sess-1:sub-A", "inv-A-1", "late cancel")
	if lateCancelled {
		t.Fatal("late cancel for old inv-A-1 must not match inv-A-2")
	}
	if _, err := gate.Decide(context.Background(), aprA2.ID, DecisionAllow, "ok A2"); err != nil {
		t.Fatalf("Decide allow A2 failed: %v", err)
	}
	if err := <-errA2Ch; err != nil || execA != 1 {
		t.Fatalf("A2 should succeed cleanly after late cancel: err=%v execA=%d", err, execA)
	}
	_ = waitForDecidedEvent(t, evCh)

	// 5. Stop + Approve concurrent race across 15 iterations -> strictly 1 terminal approval.decided per approval!
	for i := 0; i < 15; i++ {
		invID := newID("race")
		raceCtx, cancel := context.WithCancel(WithInvocationMeta(WithSessionContext(context.Background(), "sess-race", "sess-race:sub", false), invID, "call_race"))
		ran := 0
		done := make(chan error, 1)
		go func() {
			_, err := gate.ExecuteWithMeta(raceCtx, "sess-race", "k8s_scale", ApprovalMeta{TargetScope: "k8s:dev-a"}, nil, func(context.Context) (string, error) {
				ran++
				return "ran", nil
			})
			done <- err
		}()
		raceApr := waitForApprovalEvent(t, evCh).Payload.(store.Approval)

		// Drain any prior events then fire Stop (ctx cancel + CancelByInvocation) and Approve concurrently!
		startGate := make(chan struct{})
		var decErr error
		decDone := make(chan struct{})
		go func() {
			<-startGate
			_, decErr = gate.Decide(context.Background(), raceApr.ID, DecisionAllow, "race approve")
			close(decDone)
		}()
		go func() {
			<-startGate
			cancel()
			_, _, _ = gate.CancelByInvocation(context.Background(), "sess-race:sub", invID, "race stop")
		}()
		close(startGate)
		<-decDone
		execErr := <-done
		cancel()

		// Collect all approval.decided events emitted for this approvalID.
		var decidedEvents []ApprovalDecidedPayload
		collectTimer := time.NewTimer(25 * time.Millisecond)
	collectLoop:
		for {
			select {
			case ev := <-evCh:
				if ev.Type == eventbus.EventApprovalDecided {
					if p, ok := ev.Payload.(ApprovalDecidedPayload); ok && p.ApprovalID == raceApr.ID {
						decidedEvents = append(decidedEvents, p)
					}
				}
			case <-collectTimer.C:
				break collectLoop
			}
		}
		collectTimer.Stop()

		if len(decidedEvents) != 1 {
			t.Fatalf("iter %d: expected STRICTLY 1 approval.decided broadcast, got %d: %+v", i, len(decidedEvents), decidedEvents)
		}
		switch decidedEvents[0].Outcome {
		case OutcomeApproved:
			if decErr != nil || execErr != nil || ran != 1 {
				t.Fatalf("iter %d approved mismatch: decErr=%v execErr=%v ran=%d", i, decErr, execErr, ran)
			}
		case OutcomeCancelled:
			if ran != 0 || execErr == nil {
				t.Fatalf("iter %d cancelled must have 0 exec: ran=%d execErr=%v", i, ran, execErr)
			}
		default:
			t.Fatalf("iter %d unexpected outcome %q", i, decidedEvents[0].Outcome)
		}
	}
}

func TestR07TimeoutBroadcastsUnifiedTimedOutOutcome(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "timeout.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	bus := eventbus.New()
	gate := NewApprovalGate(st, bus, 60*time.Millisecond)
	gate.RegisterTool("k8s_scale", RiskMutating)

	evCh, unsub := bus.Subscribe(16)
	defer unsub()

	ctx := WithInvocationMeta(WithSessionContext(context.Background(), "sess-to", "sess-to:t1", false), "inv-to-1", "call_to")
	_, err = gate.ExecuteWithMeta(ctx, "sess-to", "k8s_scale", ApprovalMeta{TargetScope: "k8s:dev-a"}, nil, func(context.Context) (string, error) {
		return "should-not-run", nil
	})
	if !errors.Is(err, ErrApprovalTimeout) {
		t.Fatalf("expected ErrApprovalTimeout, got %v", err)
	}
	dec := waitForDecidedEvent(t, evCh)
	if dec.Outcome != OutcomeTimedOut || dec.InvocationID != "inv-to-1" || dec.ToolCallID != "call_to" || dec.ApprovalID == "" {
		t.Fatalf("unexpected timeout broadcast: %+v", dec)
	}
}

func collectDecidedEventsForApproval(evCh <-chan eventbus.Event, approvalID string, window time.Duration) []ApprovalDecidedPayload {
	var out []ApprovalDecidedPayload
	timer := time.NewTimer(window)
	defer timer.Stop()
	for {
		select {
		case ev := <-evCh:
			if ev.Type == eventbus.EventApprovalDecided {
				if p, ok := ev.Payload.(ApprovalDecidedPayload); ok && p.ApprovalID == approvalID {
					out = append(out, p)
				}
			}
		case <-timer.C:
			return out
		}
	}
}

func TestR07PreWonDenyBlocksAllowAlwaysExecutionAndCache(t *testing.T) {
	gate, st, bus := newTestGate(t)
	gate.RegisterTool("k8s_scale", RiskMutating)

	evCh, unsub := bus.Subscribe(64)
	defer unsub()

	ctx := WithInvocationMeta(
		WithSessionContext(context.Background(), "sess-r07-prewon", "sess-r07-prewon:t1", false),
		"inv-prewon-1",
		"call_prewon_1",
	)
	meta := ApprovalMeta{
		Title:       "Scale api",
		Summary:     "Scale deployment api 1 -> 3",
		ClusterID:   "dev-a",
		TargetScope: "k8s:dev-a",
	}

	var execCount atomic.Int32
	execErrCh := make(chan error, 1)
	go func() {
		_, err := gate.ExecuteWithMeta(ctx, "sess-r07-prewon", "k8s_scale", meta, map[string]any{"replicas": 3}, func(context.Context) (string, error) {
			execCount.Add(1)
			return "scaled", nil
		})
		execErrCh <- err
	}()

	apr := waitForApprovalEvent(t, evCh).Payload.(store.Approval)
	if got := gate.PendingCount(); got != 1 {
		t.Fatalf("expected PendingCount() == 1 while waiting, got %d", got)
	}

	// Deterministic fault injection: another path already won pending -> deny in SQLite.
	won, err := st.UpdateApprovalDecisionIfPending(context.Background(), apr.ID, DecisionDeny, "pre-won deny in sqlite")
	if err != nil || !won {
		t.Fatalf("pre-winning pending -> deny failed: won=%v err=%v", won, err)
	}

	// Now submit allow_always against the losing gate path.
	rec, decErr := gate.Decide(context.Background(), apr.ID, DecisionAllowAlways, "late allow_always")
	if !errors.Is(decErr, ErrApprovalAlreadyDecided) {
		t.Fatalf("expected ErrApprovalAlreadyDecided when SQLite already decided deny, got rec=%+v err=%v", rec, decErr)
	}
	if rec.Status != DecisionDeny {
		t.Fatalf("expected Decide to return stored deny status, got %q", rec.Status)
	}

	// Waiting tool call must converge to stored deny with ZERO execution.
	execErr := <-execErrCh
	if !errors.Is(execErr, ErrApprovalDenied) {
		t.Fatalf("expected tool execution to converge to ErrApprovalDenied, got %v", execErr)
	}
	if got := execCount.Load(); got != 0 {
		t.Fatalf("expected tool execution callback count === 0, got %d", got)
	}

	// Stored SQLite record must remain deny.
	stored, err := st.GetApproval(context.Background(), apr.ID)
	if err != nil {
		t.Fatalf("GetApproval: %v", err)
	}
	if stored.Status != DecisionDeny {
		t.Fatalf("expected stored SQLite status to stay %q, got %q", DecisionDeny, stored.Status)
	}

	// Waiter maps and allowAlways cache must both be clean (0 entries).
	if got := gate.PendingCount(); got != 0 {
		t.Fatalf("expected PendingCount() == 0 after lost CAS, got %d", got)
	}
	gate.mu.Lock()
	cacheLen := len(gate.allowAlways)
	invPendingLen := len(gate.pendingByInvocation)
	gate.mu.Unlock()
	if cacheLen != 0 {
		t.Fatalf("expected allowAlways cache count === 0, got %d", cacheLen)
	}
	if invPendingLen != 0 {
		t.Fatalf("expected pendingByInvocation count === 0, got %d", invPendingLen)
	}

	// Zero conflicting or duplicate approval.decided events from the losing path.
	decidedEvents := collectDecidedEventsForApproval(evCh, apr.ID, 30*time.Millisecond)
	if len(decidedEvents) != 0 {
		t.Fatalf("expected 0 conflicting/duplicate approval.decided events for lost CAS, got %+v", decidedEvents)
	}

	// Subsequent identical call MUST still prompt (proving allowAlways was NOT cached).
	ctx2 := WithInvocationMeta(
		WithSessionContext(context.Background(), "sess-r07-prewon", "sess-r07-prewon:t1", false),
		"inv-prewon-2",
		"call_prewon_2",
	)
	execErrCh2 := make(chan error, 1)
	go func() {
		_, err := gate.ExecuteWithMeta(ctx2, "sess-r07-prewon", "k8s_scale", meta, map[string]any{"replicas": 4}, func(context.Context) (string, error) {
			execCount.Add(1)
			return "should-not-auto-allow", nil
		})
		execErrCh2 <- err
	}()

	apr2 := waitForApprovalEvent(t, evCh).Payload.(store.Approval)
	if apr2.ID == apr.ID {
		t.Fatalf("expected new approval prompt for subsequent identical call, got same ID %s", apr2.ID)
	}
	if _, err := gate.Decide(context.Background(), apr2.ID, DecisionDeny, "deny second prompt"); err != nil {
		t.Fatalf("Decide deny on second prompt: %v", err)
	}
	if err := <-execErrCh2; !errors.Is(err, ErrApprovalDenied) {
		t.Fatalf("expected ErrApprovalDenied on second prompt, got %v", err)
	}
	if got := execCount.Load(); got != 0 {
		t.Fatalf("expected total tool executions === 0, got %d", got)
	}
}

func TestR07ClosedDBPersistenceFailureBlocksExecutionAndCache(t *testing.T) {
	gate, st, bus := newTestGate(t)
	gate.RegisterTool("k8s_scale", RiskMutating)

	evCh, unsub := bus.Subscribe(64)
	defer unsub()

	ctx := WithInvocationMeta(
		WithSessionContext(context.Background(), "sess-r07-closeddb", "sess-r07-closeddb:t1", false),
		"inv-closed-1",
		"call_closed_1",
	)
	meta := ApprovalMeta{
		Title:       "Scale web",
		Summary:     "Scale deployment web 1 -> 2",
		ClusterID:   "dev-a",
		TargetScope: "k8s:dev-a",
	}

	var execCount atomic.Int32
	execErrCh := make(chan error, 1)
	go func() {
		_, err := gate.ExecuteWithMeta(ctx, "sess-r07-closeddb", "k8s_scale", meta, map[string]any{"replicas": 2}, func(context.Context) (string, error) {
			execCount.Add(1)
			return "scaled", nil
		})
		execErrCh <- err
	}()

	apr := waitForApprovalEvent(t, evCh).Payload.(store.Approval)
	if got := gate.PendingCount(); got != 1 {
		t.Fatalf("expected PendingCount() == 1 while waiting, got %d", got)
	}

	// Deterministic fault injection: close SQLite DB before Decide persists.
	if err := st.Close(); err != nil {
		t.Fatalf("st.Close: %v", err)
	}

	// Decide(allow_always) MUST fail with DB error, never execute tool, never cache allowAlways,
	// clean up the pending waiter, and emit zero approved terminal events.
	_, decErr := gate.Decide(context.Background(), apr.ID, DecisionAllowAlways, "allow on closed db")
	if decErr == nil {
		t.Fatal("expected DB persistence error from Decide on closed SQLite DB, got nil")
	}

	execErr := <-execErrCh
	if execErr == nil {
		t.Fatal("expected waiting tool call to abort with error when DB persistence fails, got nil")
	}
	if got := execCount.Load(); got != 0 {
		t.Fatalf("expected tool execution callback count === 0, got %d", got)
	}

	if got := gate.PendingCount(); got != 0 {
		t.Fatalf("expected PendingCount() == 0 after DB persistence failure, got %d", got)
	}
	gate.mu.Lock()
	cacheLen := len(gate.allowAlways)
	invPendingLen := len(gate.pendingByInvocation)
	gate.mu.Unlock()
	if cacheLen != 0 {
		t.Fatalf("expected allowAlways cache count === 0, got %d", cacheLen)
	}
	if invPendingLen != 0 {
		t.Fatalf("expected pendingByInvocation count === 0, got %d", invPendingLen)
	}

	decidedEvents := collectDecidedEventsForApproval(evCh, apr.ID, 30*time.Millisecond)
	if len(decidedEvents) != 0 {
		t.Fatalf("expected 0 approval.decided events on DB persistence failure, got %+v", decidedEvents)
	}
}

func TestR07CancelAndTimeoutHonorSQLitePersistenceWinner(t *testing.T) {
	t.Run("CancelByInvocation_PreWonDeny", func(t *testing.T) {
		gate, st, bus := newTestGate(t)
		gate.RegisterTool("k8s_scale", RiskMutating)
		evCh, unsub := bus.Subscribe(32)
		defer unsub()

		ctx := WithInvocationMeta(
			WithSessionContext(context.Background(), "sess-cbi", "sess-cbi:t1", false),
			"inv-cbi-1",
			"call_cbi_1",
		)
		var execCount atomic.Int32
		errCh := make(chan error, 1)
		go func() {
			_, err := gate.ExecuteWithMeta(ctx, "sess-cbi", "k8s_scale", ApprovalMeta{TargetScope: "k8s:dev-a"}, nil, func(context.Context) (string, error) {
				execCount.Add(1)
				return "ran", nil
			})
			errCh <- err
		}()
		apr := waitForApprovalEvent(t, evCh).Payload.(store.Approval)

		won, err := st.UpdateApprovalDecisionIfPending(context.Background(), apr.ID, DecisionDeny, "already denied")
		if err != nil || !won {
			t.Fatalf("pre-win deny: won=%v err=%v", won, err)
		}

		cancelled, id, err := gate.CancelByInvocation(context.Background(), "sess-cbi:t1", "inv-cbi-1", "late stop")
		if err != nil || cancelled || id != "" {
			t.Fatalf("CancelByInvocation after pre-won deny = (%v, %q, %v), want (false, \"\", nil)", cancelled, id, err)
		}
		if err := <-errCh; !errors.Is(err, ErrApprovalDenied) {
			t.Fatalf("expected ErrApprovalDenied, got %v", err)
		}
		if execCount.Load() != 0 || gate.PendingCount() != 0 {
			t.Fatalf("expected 0 exec and 0 pending, got exec=%d pending=%d", execCount.Load(), gate.PendingCount())
		}
		if evs := collectDecidedEventsForApproval(evCh, apr.ID, 25*time.Millisecond); len(evs) != 0 {
			t.Fatalf("expected 0 terminal events from losing CancelByInvocation, got %+v", evs)
		}
	})

	t.Run("CancelApproval_ClosedDB", func(t *testing.T) {
		gate, st, bus := newTestGate(t)
		gate.RegisterTool("k8s_scale", RiskMutating)
		evCh, unsub := bus.Subscribe(32)
		defer unsub()

		var execCount atomic.Int32
		errCh := make(chan error, 1)
		go func() {
			_, err := gate.ExecuteWithMeta(context.Background(), "sess-ca", "k8s_scale", ApprovalMeta{TargetScope: "k8s:dev-a"}, nil, func(context.Context) (string, error) {
				execCount.Add(1)
				return "ran", nil
			})
			errCh <- err
		}()
		apr := waitForApprovalEvent(t, evCh).Payload.(store.Approval)
		_ = st.Close()

		cancelled, err := gate.CancelApproval(context.Background(), apr.ID, "cancel on closed db")
		if err == nil || cancelled {
			t.Fatalf("CancelApproval on closed DB = (%v, %v), want (false, dbErr)", cancelled, err)
		}
		if err := <-errCh; err == nil {
			t.Fatal("expected waiting call to abort with error on closed DB")
		}
		if execCount.Load() != 0 || gate.PendingCount() != 0 {
			t.Fatalf("expected 0 exec and 0 pending, got exec=%d pending=%d", execCount.Load(), gate.PendingCount())
		}
		if evs := collectDecidedEventsForApproval(evCh, apr.ID, 25*time.Millisecond); len(evs) != 0 {
			t.Fatalf("expected 0 terminal events on closed DB CancelApproval, got %+v", evs)
		}
	})

	t.Run("Timeout_PreWonDeny_And_ClosedDB", func(t *testing.T) {
		st, err := store.Open(filepath.Join(t.TempDir(), "timeout-r07.db"))
		if err != nil {
			t.Fatal(err)
		}
		defer st.Close()
		bus := eventbus.New()
		gate := NewApprovalGate(st, bus, 120*time.Millisecond)
		gate.RegisterTool("k8s_scale", RiskMutating)
		evCh, unsub := bus.Subscribe(32)
		defer unsub()

		// 1. Pre-won deny before timeout fires -> converges to deny, 0 exec, 0 conflicting timeout events.
		var execCount atomic.Int32
		errCh := make(chan error, 1)
		go func() {
			_, err := gate.ExecuteWithMeta(context.Background(), "sess-to-r07", "k8s_scale", ApprovalMeta{TargetScope: "k8s:dev-a"}, nil, func(context.Context) (string, error) {
				execCount.Add(1)
				return "ran", nil
			})
			errCh <- err
		}()
		apr := waitForApprovalEvent(t, evCh).Payload.(store.Approval)
		won, err := st.UpdateApprovalDecisionIfPending(context.Background(), apr.ID, DecisionDeny, "pre-won before timeout")
		if err != nil || !won {
			t.Fatalf("pre-win deny: won=%v err=%v", won, err)
		}
		if err := <-errCh; !errors.Is(err, ErrApprovalDenied) {
			t.Fatalf("expected timeout path to converge to stored ErrApprovalDenied, got %v", err)
		}
		stored, err := st.GetApproval(context.Background(), apr.ID)
		if err != nil || stored.Status != DecisionDeny {
			t.Fatalf("expected stored status deny, got %+v err=%v", stored, err)
		}
		if execCount.Load() != 0 || gate.PendingCount() != 0 {
			t.Fatalf("expected 0 exec and 0 pending, got exec=%d pending=%d", execCount.Load(), gate.PendingCount())
		}
		if evs := collectDecidedEventsForApproval(evCh, apr.ID, 30*time.Millisecond); len(evs) != 0 {
			t.Fatalf("expected 0 conflicting timeout events after pre-won deny, got %+v", evs)
		}

		// 2. Closed DB before timeout fires -> aborts with ErrApprovalTimeout, 0 pending, 0 terminal events.
		errCh2 := make(chan error, 1)
		go func() {
			_, err := gate.ExecuteWithMeta(context.Background(), "sess-to-r07", "k8s_scale", ApprovalMeta{TargetScope: "k8s:dev-a"}, nil, func(context.Context) (string, error) {
				execCount.Add(1)
				return "ran", nil
			})
			errCh2 <- err
		}()
		apr2 := waitForApprovalEvent(t, evCh).Payload.(store.Approval)
		_ = st.Close()
		if err := <-errCh2; !errors.Is(err, ErrApprovalTimeout) {
			t.Fatalf("expected ErrApprovalTimeout wrapped with DB error, got %v", err)
		}
		if execCount.Load() != 0 || gate.PendingCount() != 0 {
			t.Fatalf("expected 0 exec and 0 pending after closed DB timeout, got exec=%d pending=%d", execCount.Load(), gate.PendingCount())
		}
		if evs := collectDecidedEventsForApproval(evCh, apr2.ID, 30*time.Millisecond); len(evs) != 0 {
			t.Fatalf("expected 0 terminal events on closed DB timeout, got %+v", evs)
		}
	})

	t.Run("InMemoryNoStore_SingleWinner", func(t *testing.T) {
		bus := eventbus.New()
		gate := NewApprovalGate(nil, bus, 5*time.Second)
		gate.RegisterTool("k8s_scale", RiskMutating)
		evCh, unsub := bus.Subscribe(64)
		defer unsub()

		ctx := WithInvocationMeta(
			WithSessionContext(context.Background(), "sess-mem", "sess-mem:t1", false),
			"inv-mem-1",
			"call_mem_1",
		)
		var execCount atomic.Int32
		errCh := make(chan error, 1)
		go func() {
			_, err := gate.ExecuteWithMeta(ctx, "sess-mem", "k8s_scale", ApprovalMeta{TargetScope: "k8s:dev-a"}, nil, func(context.Context) (string, error) {
				execCount.Add(1)
				return "ran", nil
			})
			errCh <- err
		}()
		apr := waitForApprovalEvent(t, evCh).Payload.(store.Approval)

		start := make(chan struct{})
		decErrCh := make(chan error, 1)
		cancelResCh := make(chan bool, 1)
		go func() {
			<-start
			_, err := gate.Decide(context.Background(), apr.ID, DecisionAllowAlways, "approve in mem")
			decErrCh <- err
		}()
		go func() {
			<-start
			ok, _, _ := gate.CancelByInvocation(context.Background(), "sess-mem:t1", "inv-mem-1", "cancel in mem")
			cancelResCh <- ok
		}()
		close(start)

		decErr := <-decErrCh
		cancelled := <-cancelResCh
		execErr := <-errCh

		evs := collectDecidedEventsForApproval(evCh, apr.ID, 30*time.Millisecond)
		if len(evs) != 1 {
			t.Fatalf("expected strictly 1 approval.decided event in memory mode, got %+v", evs)
		}
		if gate.PendingCount() != 0 {
			t.Fatalf("expected PendingCount() == 0, got %d", gate.PendingCount())
		}
		gate.mu.Lock()
		cacheLen := len(gate.allowAlways)
		gate.mu.Unlock()

		switch evs[0].Outcome {
		case OutcomeApproved:
			if decErr != nil || cancelled || execErr != nil || execCount.Load() != 1 || cacheLen != 1 {
				t.Fatalf("approved mismatch: decErr=%v cancelled=%v execErr=%v exec=%d cache=%d", decErr, cancelled, execErr, execCount.Load(), cacheLen)
			}
		case OutcomeCancelled:
			if (!errors.Is(decErr, ErrApprovalAlreadyDecided) && !errors.Is(decErr, ErrApprovalNotFound)) || !cancelled || execErr == nil || execCount.Load() != 0 || cacheLen != 0 {
				t.Fatalf("cancelled mismatch: decErr=%v cancelled=%v execErr=%v exec=%d cache=%d", decErr, cancelled, execErr, execCount.Load(), cacheLen)
			}
		default:
			t.Fatalf("unexpected outcome %q", evs[0].Outcome)
		}
	})
}

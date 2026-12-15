package policy

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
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

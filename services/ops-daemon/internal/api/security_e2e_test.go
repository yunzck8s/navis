package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/mcp"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/policy"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

func callMCPToolWithMeta(
	t *testing.T,
	mcpURL, token, sessionHeader, toolName string,
	args map[string]any,
	meta map[string]any,
) (int, map[string]any, string) {
	t.Helper()
	params := map[string]any{
		"name":      toolName,
		"arguments": args,
	}
	if len(meta) > 0 {
		params["_meta"] = meta
	}
	payload := map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params":  params,
	}
	b, _ := json.Marshal(payload)
	req, _ := http.NewRequest(http.MethodPost, mcpURL, bytes.NewReader(b))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if sessionHeader != "" {
		req.Header.Set(mcp.SessionIDHeader, sessionHeader)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("MCP POST %s: %v", toolName, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	var out map[string]any
	_ = decodeMCPBody(resp.Header.Get("Content-Type"), raw, &out)
	return resp.StatusCode, out, string(raw)
}

func TestR03DualEntryLeaseMatrixIdentityFailClosedAndConcurrentChildren(t *testing.T) {
	srv, ctrlTS, gwTS, token, _ := setupE2EServer(t)
	ctx := context.Background()

	// Seed an enabled API profile so POST /api/leases can mint model+MCP leases.
	if err := srv.store.UpsertProfile(ctx, store.ModelProfile{
		ID:         "sec-prof",
		Name:       "Security Profile",
		Track:      store.TrackAPIKey,
		Provider:   "anthropic",
		Protocol:   store.ProtocolAnthropic,
		BaseURL:    "https://api.anthropic.com",
		Model:      "claude-sonnet-4-6",
		AuthHeader: store.AuthXAPIKey,
		APIKey:     "sk-ant-test",
		Enabled:    true,
	}); err != nil {
		t.Fatal(err)
	}

	// 1. Missing root session: BOTH /api/leases and /api/mcp-leases MUST fail closed with 404!
	for _, ep := range []struct {
		path string
		body map[string]any
	}{
		{"/api/leases", map[string]any{"profileId": "sec-prof", "sessionId": "sess-missing"}},
		{"/api/mcp-leases", map[string]any{"sessionId": "sess-missing"}},
	} {
		code, raw := doAuthJSON(t, http.MethodPost, ctrlTS.URL+ep.path, token, ep.body)
		if code != http.StatusNotFound {
			t.Fatalf("%s missing root session expected 404, got %d (%s)", ep.path, code, raw)
		}
	}

	// 2. Empty workspaceDir session: BOTH /api/leases and /api/mcp-leases MUST fail closed with 400!
	if err := srv.store.UpsertSession(ctx, store.Session{
		ID:           "sess-empty-dir",
		Title:        "No Dir",
		WorkspaceDir: "",
	}); err != nil {
		t.Fatal(err)
	}
	for _, ep := range []struct {
		path string
		body map[string]any
	}{
		{"/api/leases", map[string]any{"profileId": "sec-prof", "sessionId": "sess-empty-dir"}},
		{"/api/mcp-leases", map[string]any{"sessionId": "sess-empty-dir"}},
	} {
		code, raw := doAuthJSON(t, http.MethodPost, ctrlTS.URL+ep.path, token, ep.body)
		if code != http.StatusBadRequest {
			t.Fatalf("%s empty workspaceDir expected 400, got %d (%s)", ep.path, code, raw)
		}
	}
	// Direct /mcp call for empty-dir session MUST return 403 (never fall back to defaultWS!).
	emptyMCPCode, _, _ := callMCPToolWithMeta(t, ctrlTS.URL+"/mcp", token, "sess-empty-dir", "navis_workspace_info", map[string]any{}, nil)
	if emptyMCPCode != http.StatusForbidden {
		t.Fatalf("/mcp with empty-dir session expected 403, got %d", emptyMCPCode)
	}

	// 3. Keyless / sentinel token ("navis-local-no-key") MUST be rejected at /mcp with 401!
	sentinelCode, _, _ := callMCPToolWithMeta(t, gwTS.URL+"/mcp", "navis-local-no-key", "", "navis_workspace_info", map[string]any{}, nil)
	if sentinelCode != http.StatusUnauthorized {
		t.Fatalf("sentinel token at /mcp expected 401, got %d", sentinelCode)
	}

	// 4. POST /api/sessions/identity double registration preserves existing metadata!
	parentWS := filepath.Join(t.TempDir(), "parent-workspace")
	_ = os.MkdirAll(parentWS, 0o755)
	_ = os.WriteFile(filepath.Join(parentWS, "shared.txt"), []byte("PARENT_WORKSPACE_DATA"), 0o644)

	if err := srv.store.UpsertSession(ctx, store.Session{
		ID:             "sess-parent",
		Title:          "Keep My Custom Title",
		Harness:        "pi",
		ProfileID:      "sec-prof",
		Model:          "claude-sonnet-4-6",
		WorkspaceDir:   parentWS,
		SandboxMode:    "local",
		PermissionMode: "ask",
		Status:         "running",
		MountsJSON:     json.RawMessage(`[{"hostPath":"/work","mode":"rw"}]`),
		ReadOnly:       false,
	}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		code, raw := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/sessions/identity", token, map[string]any{
			"id":           "sess-parent",
			"workspaceDir": parentWS,
			"readOnly":     false,
		})
		if code != http.StatusOK {
			t.Fatalf("POST /api/sessions/identity #%d failed: %d %s", i+1, code, raw)
		}
	}
	parentAfter, err := srv.store.GetSession(ctx, "sess-parent")
	if err != nil {
		t.Fatal(err)
	}
	if parentAfter.Title != "Keep My Custom Title" || parentAfter.Model != "claude-sonnet-4-6" ||
		parentAfter.ProfileID != "sec-prof" || parentAfter.PermissionMode != "ask" ||
		string(parentAfter.MountsJSON) != `[{"hostPath":"/work","mode":"rw"}]` {
		t.Fatalf("POST /api/sessions/identity clobbered session metadata: %+v", parentAfter)
	}

	// 5. Mint BOTH lease types:
	//    - Explore child (readOnly=true, taskScope="sess-parent:explore") via /api/mcp-leases
	//    - General child (readOnly=false, taskScope="sess-parent:general") via /api/leases
	codeExp, rawExp := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/mcp-leases", token, map[string]any{
		"sessionId": "sess-parent",
		"taskScope": "sess-parent:explore",
		"readOnly":  true,
	})
	if codeExp != http.StatusOK {
		t.Fatalf("issue explore mcp-lease failed: %d %s", codeExp, rawExp)
	}
	var expLease struct {
		Token              string `json:"token"`
		WorkspaceSessionID string `json:"workspaceSessionId"`
		TaskScope          string `json:"taskScope"`
		ReadOnly           bool   `json:"readOnly"`
	}
	_ = json.Unmarshal(rawExp, &expLease)
	if !expLease.ReadOnly || expLease.WorkspaceSessionID != "sess-parent" || expLease.TaskScope != "sess-parent:explore" {
		t.Fatalf("unexpected explore lease claims: %+v", expLease)
	}

	codeGen, rawGen := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/leases", token, map[string]any{
		"profileId": "sec-prof",
		"sessionId": "sess-parent",
		"taskScope": "sess-parent:general",
		"readOnly":  false,
	})
	if codeGen != http.StatusOK {
		t.Fatalf("issue general lease failed: %d %s", codeGen, rawGen)
	}
	var genLease struct {
		Token              string `json:"token"`
		WorkspaceSessionID string `json:"workspaceSessionId"`
		TaskScope          string `json:"taskScope"`
		ReadOnly           bool   `json:"readOnly"`
	}
	_ = json.Unmarshal(rawGen, &genLease)
	if genLease.ReadOnly || genLease.WorkspaceSessionID != "sess-parent" || genLease.TaskScope != "sess-parent:general" {
		t.Fatalf("unexpected general lease claims: %+v", genLease)
	}

	// Parent session read_only in SQLite MUST NOT be mutated by temporary read-only child lease!
	parentCheck, _ := srv.store.GetSession(ctx, "sess-parent")
	if parentCheck.ReadOnly {
		t.Fatal("temporary read-only child lease mutated parent sessions.read_only!")
	}

	// 6. X-Navis-Session-Id mismatch MUST return HTTP 403 (ErrLeaseSessionMismatch) on BOTH lease types!
	for _, tok := range []string{expLease.Token, genLease.Token} {
		mmCode, _, mmRaw := callMCPToolWithMeta(t, gwTS.URL+"/mcp", tok, "sess-hijack-other", "navis_workspace_info", map[string]any{}, nil)
		if mmCode != http.StatusForbidden || !strings.Contains(mmRaw, "does not match lease claims") {
			t.Fatalf("expected 403 ErrLeaseSessionMismatch, got code=%d body=%s", mmCode, mmRaw)
		}
	}

	// 7. Register a test mutating tool and run Explore + General CONCURRENTLY sharing parent workspace!
	srv.gate.RegisterTool("test_child_mutate", policy.RiskMutating)
	var mutateCount int
	var mu sync.Mutex
	sdk.AddTool(srv.mcpSrv.SDKServer(), &sdk.Tool{
		Name:        "test_child_mutate",
		Description: "Test mutating tool for concurrent Explore/General verification.",
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in map[string]any) (*sdk.CallToolResult, map[string]any, error) {
		var out map[string]any
		_, err := srv.gate.ExecuteWithMeta(ctx, mcp.SessionIDFromContext(ctx), "test_child_mutate", policy.ApprovalMeta{
			Title:       "Mutate",
			Summary:     "Mutate test",
			TargetScope: "k8s:dev-a",
		}, in, func(context.Context) (string, error) {
			mu.Lock()
			mutateCount++
			mu.Unlock()
			out = map[string]any{"ok": true, "sessionId": mcp.SessionIDFromContext(ctx)}
			return "ok", nil
		})
		return nil, out, err
	})

	evCh, unsub := srv.bus.Subscribe(64)
	defer unsub()

	var wg sync.WaitGroup
	wg.Add(2)
	var expMutBody, genMutBody map[string]any

	// Explore child: reads parent workspace (OK) and tries mutating tool (BLOCKED, 0 approval card!).
	go func() {
		defer wg.Done()
		c, b, _ := callMCPToolWithMeta(t, gwTS.URL+"/mcp", expLease.Token, "sess-parent:explore", "navis_read_context", map[string]any{"path": "shared.txt"}, nil)
		if raw, _ := json.Marshal(b); c != http.StatusOK || !strings.Contains(string(raw), "PARENT_WORKSPACE_DATA") {
			t.Errorf("Explore failed to read parent workspace: code=%d body=%s", c, raw)
		}
		_, expMutBody, _ = callMCPToolWithMeta(t, gwTS.URL+"/mcp", expLease.Token, "sess-parent:explore", "test_child_mutate", map[string]any{"who": "explore"}, nil)
	}()

	// General child: reads parent workspace (OK) and runs mutating tool (prompts, approves, executes!).
	go func() {
		defer wg.Done()
		c, b, _ := callMCPToolWithMeta(t, gwTS.URL+"/mcp", genLease.Token, "sess-parent:general", "navis_read_context", map[string]any{"path": "shared.txt"}, nil)
		if raw, _ := json.Marshal(b); c != http.StatusOK || !strings.Contains(string(raw), "PARENT_WORKSPACE_DATA") {
			t.Errorf("General failed to read parent workspace: code=%d body=%s", c, raw)
		}
		_, genMutBody, _ = callMCPToolWithMeta(t, gwTS.URL+"/mcp", genLease.Token, "sess-parent:general", "test_child_mutate", map[string]any{"who": "general"}, nil)
	}()

	// Only General's approval should appear!
	var genApr store.Approval
	deadline := time.After(4 * time.Second)
	for genApr.ID == "" {
		select {
		case ev := <-evCh:
			if ev.Type == eventbus.EventApprovalRequested {
				if rec, ok := ev.Payload.(store.Approval); ok {
					if rec.TaskScope == "sess-parent:explore" {
						t.Fatalf("Explore read-only child must NEVER emit approval.requested: %+v", rec)
					}
					genApr = rec
				}
			}
		case <-deadline:
			t.Fatal("timed out waiting for General approval.requested")
		}
	}
	if genApr.SessionID != "sess-parent" || genApr.TaskScope != "sess-parent:general" {
		t.Fatalf("unexpected General approval identity: %+v", genApr)
	}
	decCode, decRaw := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/approvals/"+genApr.ID+"/decide", token, map[string]any{
		"decision": "allow",
	})
	if decCode != http.StatusOK {
		t.Fatalf("decide General failed: %d %s", decCode, decRaw)
	}
	wg.Wait()

	if raw, _ := json.Marshal(expMutBody); !strings.Contains(string(raw), "read-only session") {
		t.Fatalf("Explore mutating call expected ErrReadOnlySessionBlocked, got %s", raw)
	}
	if raw, _ := json.Marshal(genMutBody); !strings.Contains(string(raw), `"ok":true`) || !strings.Contains(string(raw), `"sess-parent"`) {
		t.Fatalf("General mutating call failed: %s", raw)
	}
	if mutateCount != 1 {
		t.Fatalf("expected strictly 1 execution (General only), got %d", mutateCount)
	}

	// 8. Expired leases on BOTH /api/leases and /api/mcp-leases MUST return 401 at /mcp!
	baseTime := time.Now().UTC()
	curTime := baseTime
	srv.now = func() time.Time { return curTime }

	_, rawExp1 := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/leases", token, map[string]any{
		"profileId":  "sec-prof",
		"sessionId":  "sess-parent",
		"ttlSeconds": 0.05,
	})
	var l1 struct{ Token string `json:"token"` }
	_ = json.Unmarshal(rawExp1, &l1)

	_, rawExp2 := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/mcp-leases", token, map[string]any{
		"sessionId":  "sess-parent",
		"ttlSeconds": 0.05,
	})
	var l2 struct{ Token string `json:"token"` }
	_ = json.Unmarshal(rawExp2, &l2)

	curTime = baseTime.Add(2 * time.Second)
	for _, tok := range []string{l1.Token, l2.Token} {
		expCode, _, _ := callMCPToolWithMeta(t, gwTS.URL+"/mcp", tok, "", "navis_workspace_info", map[string]any{}, nil)
		if expCode != http.StatusUnauthorized {
			t.Fatalf("expired lease token expected 401 at /mcp, got %d", expCode)
		}
	}

	// 9. Store DB error (closed DB): BOTH /api/leases, /api/mcp-leases, and /mcp MUST fail closed (503)!
	_ = srv.store.Close()
	c1, _ := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/leases", token, map[string]any{
		"profileId": "sec-prof", "sessionId": "sess-parent",
	})
	c2, _ := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/mcp-leases", token, map[string]any{
		"sessionId": "sess-parent",
	})
	c3, _, _ := callMCPToolWithMeta(t, gwTS.URL+"/mcp", genLease.Token, "", "navis_workspace_info", map[string]any{}, nil)
	if c1 != http.StatusServiceUnavailable || c2 != http.StatusServiceUnavailable || c3 != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 on store DB error across all 3 paths, got leases=%d mcp-leases=%d mcp=%d", c1, c2, c3)
	}
}

func TestR02R06R07RESTProdRejectUpdatedInputRejectAndCancelByInvocation(t *testing.T) {
	srv, ctrlTS, gwTS, token, wsDir := setupE2EServer(t)
	ctx := context.Background()

	if err := srv.store.RegisterSessionIdentity(ctx, "sess-r07", wsDir, false); err != nil {
		t.Fatal(err)
	}

	// Register a test tool that supports toggling PROD flag via input so we can test R02/R06/R07 over REST!
	srv.gate.RegisterTool("test_rest_op", policy.RiskMutating)
	var mu sync.Mutex
	execByTag := map[string]int{}
	sdk.AddTool(srv.mcpSrv.SDKServer(), &sdk.Tool{
		Name:        "test_rest_op",
		Description: "Test tool for R02/R06/R07 REST tests.",
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in struct {
		Tag  string `json:"tag"`
		Prod bool   `json:"prod,omitempty"`
	}) (*sdk.CallToolResult, map[string]any, error) {
		scope := "k8s:dev-a"
		if in.Prod {
			scope = "k8s:prod-1"
		}
		meta := policy.ApprovalMeta{
			Title:        "Op " + in.Tag,
			Summary:      "Run " + in.Tag,
			ClusterID:    scope,
			TargetScope:  scope,
			IsProdTarget: in.Prod,
		}
		var out map[string]any
		_, err := srv.gate.ExecuteWithMeta(ctx, mcp.SessionIDFromContext(ctx), "test_rest_op", meta, in, func(context.Context) (string, error) {
			mu.Lock()
			execByTag[in.Tag]++
			mu.Unlock()
			out = map[string]any{"ok": true, "tag": in.Tag}
			return "ok", nil
		})
		return nil, out, err
	})

	// Mint two distinct child leases under sess-r07: sub-A and sub-B.
	mintChild := func(taskScope string) string {
		code, raw := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/mcp-leases", token, map[string]any{
			"sessionId": "sess-r07",
			"taskScope": taskScope,
			"readOnly":  false,
		})
		if code != http.StatusOK {
			t.Fatalf("mintChild(%s): %d %s", taskScope, code, raw)
		}
		var out struct{ Token string `json:"token"` }
		_ = json.Unmarshal(raw, &out)
		return out.Token
	}
	tokA := mintChild("sess-r07:sub-A")
	tokB := mintChild("sess-r07:sub-B")

	evCh, unsub := srv.bus.Subscribe(64)
	defer unsub()

	waitReq := func() store.Approval {
		deadline := time.After(4 * time.Second)
		for {
			select {
			case ev := <-evCh:
				if ev.Type == eventbus.EventApprovalRequested {
					if rec, ok := ev.Payload.(store.Approval); ok {
						return rec
					}
				}
			case <-deadline:
				t.Fatal("timed out waiting for approval.requested")
			}
		}
	}

	// 1. R02 + R06 on REST /api/approvals/:id/decide:
	//    - Direct API allow_always on PROD returns 400 ErrAllowAlwaysDisallowed!
	//    - Any non-empty updatedInput returns 400 (Channel A is read-only) without resolving the card!
	doneProd := make(chan map[string]any, 1)
	go func() {
		_, b, _ := callMCPToolWithMeta(t, gwTS.URL+"/mcp", tokA, "sess-r07:sub-A", "test_rest_op",
			map[string]any{"tag": "prod-op", "prod": true},
			map[string]any{"navisInvocationId": "inv-prod-1", "navisToolCallId": "call_prod"})
		doneProd <- b
	}()
	aprProd := waitReq()

	// R02: allow_always on PROD -> HTTP 400!
	codeAlways, rawAlways := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/approvals/"+aprProd.ID+"/decide", token, map[string]any{
		"decision": "allow_always",
	})
	if codeAlways != http.StatusBadRequest || !strings.Contains(string(rawAlways), "allow_always") {
		t.Fatalf("expected 400 rejecting allow_always on PROD via REST, got %d %s", codeAlways, rawAlways)
	}

	// R06: updatedInput on Channel A -> HTTP 400! Approval MUST remain pending with 0 execution!
	codeEdit, rawEdit := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/approvals/"+aprProd.ID+"/decide", token, map[string]any{
		"decision":     "allow",
		"updatedInput": map[string]any{"tag": "tampered"},
	})
	if codeEdit != http.StatusBadRequest || !strings.Contains(string(rawEdit), "updatedInput") {
		t.Fatalf("expected 400 rejecting updatedInput on Channel A, got %d %s", codeEdit, rawEdit)
	}
	mu.Lock()
	if execByTag["prod-op"] != 0 {
		mu.Unlock()
		t.Fatal("rejected updatedInput must not execute tool")
	}
	mu.Unlock()

	// Clean allow succeeds once!
	codeAllow, _ := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/approvals/"+aprProd.ID+"/decide", token, map[string]any{
		"decision": "allow",
	})
	if codeAllow != http.StatusOK {
		t.Fatalf("expected 200 on clean allow, got %d", codeAllow)
	}
	<-doneProd

	// 2. R07: Two concurrent approvals with IDENTICAL toolCallId="call_1" under sub-A (inv-A) and sub-B (inv-B).
	doneA := make(chan map[string]any, 1)
	doneB := make(chan map[string]any, 1)
	go func() {
		_, b, _ := callMCPToolWithMeta(t, gwTS.URL+"/mcp", tokA, "sess-r07:sub-A", "test_rest_op",
			map[string]any{"tag": "A"},
			map[string]any{"navisInvocationId": "inv-A", "navisToolCallId": "call_1"})
		doneA <- b
	}()
	aprA := waitReq()

	go func() {
		_, b, _ := callMCPToolWithMeta(t, gwTS.URL+"/mcp", tokB, "sess-r07:sub-B", "test_rest_op",
			map[string]any{"tag": "B"},
			map[string]any{"navisInvocationId": "inv-B", "navisToolCallId": "call_1"})
		doneB <- b
	}()
	aprB := waitReq()

	// Cross-task cancel attempt using sub-B's lease token targeting sub-A -> HTTP 403!
	crossCode, _ := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/approvals/cancel-by-invocation", tokB, map[string]any{
		"taskScope":    "sess-r07:sub-A",
		"invocationId": "inv-A",
		"reason":       "hijack attempt",
	})
	if crossCode != http.StatusForbidden {
		t.Fatalf("cross-task cancel-by-invocation expected 403, got %d", crossCode)
	}
	// Master token with mismatched lease token field -> HTTP 403!
	crossBodyCode, _ := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/approvals/cancel-by-invocation", token, map[string]any{
		"taskScope":    "sess-r07:sub-A",
		"invocationId": "inv-A",
		"token":        tokB,
	})
	if crossBodyCode != http.StatusForbidden {
		t.Fatalf("master cancel-by-invocation with mismatched token expected 403, got %d", crossBodyCode)
	}

	// Legitimate cancel-by-invocation for sub-A -> HTTP 200 {"cancelled":true}, A exits (0 exec), B stays pending!
	cancelCode, cancelRaw := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/approvals/cancel-by-invocation", token, map[string]any{
		"taskScope":    "sess-r07:sub-A",
		"invocationId": "inv-A",
		"token":        tokA,
		"reason":       "stop sub-A",
	})
	if cancelCode != http.StatusOK || !strings.Contains(string(cancelRaw), `"cancelled":true`) {
		t.Fatalf("cancel-by-invocation(A) failed: %d %s", cancelCode, cancelRaw)
	}
	respA := <-doneA
	if raw, _ := json.Marshal(respA); !strings.Contains(string(raw), "cancelled") {
		t.Fatalf("expected sub-A cancelled error, got %s", raw)
	}

	// Approve sub-B -> executes strictly once!
	allowBCode, _ := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/approvals/"+aprB.ID+"/decide", token, map[string]any{
		"decision": "allow",
	})
	if allowBCode != http.StatusOK {
		t.Fatalf("decide allow B failed: %d", allowBCode)
	}
	respB := <-doneB
	if raw, _ := json.Marshal(respB); !strings.Contains(string(raw), `"ok":true`) {
		t.Fatalf("expected sub-B approved execution, got %s", raw)
	}

	mu.Lock()
	aCount, bCount := execByTag["A"], execByTag["B"]
	mu.Unlock()
	if aCount != 0 || bCount != 1 {
		t.Fatalf("expected exec counts A=0, B=1; got A=%d, B=%d (aprA=%s aprB=%s)", aCount, bCount, aprA.ID, aprB.ID)
	}

	// Late cancel for already-finished inv-A returns {"cancelled":false} cleanly.
	lateCode, lateRaw := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/approvals/cancel-by-invocation", token, map[string]any{
		"taskScope":    "sess-r07:sub-A",
		"invocationId": "inv-A",
	})
	if lateCode != http.StatusOK || !strings.Contains(string(lateRaw), `"cancelled":false`) {
		t.Fatalf("late cancel expected 200 cancelled=false, got %d %s", lateCode, lateRaw)
	}
}

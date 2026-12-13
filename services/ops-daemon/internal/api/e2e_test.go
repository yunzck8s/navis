package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/gateway"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/mcp"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/policy"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/scheduler"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

func setupE2EServer(t *testing.T) (*Server, *httptest.Server, *httptest.Server, string, string) {
	t.Helper()
	ctx := context.Background()
	tmp := t.TempDir()
	wsDir := filepath.Join(tmp, "workspace")
	if err := os.MkdirAll(filepath.Join(wsDir, "outputs"), 0o755); err != nil {
		t.Fatalf("mkdir workspace: %v", err)
	}
	if err := os.WriteFile(filepath.Join(wsDir, "context.md"), []byte("Navis Cowork Context"), 0o644); err != nil {
		t.Fatalf("write context.md: %v", err)
	}
	if err := os.WriteFile(filepath.Join(wsDir, "outputs", "report.md"), []byte("# Postmortem"), 0o644); err != nil {
		t.Fatalf("write report.md: %v", err)
	}
	// Secret outside workspace for path traversal test.
	if err := os.WriteFile(filepath.Join(tmp, "outside.txt"), []byte("SECRET"), 0o644); err != nil {
		t.Fatalf("write outside.txt: %v", err)
	}

	st, err := store.Open(filepath.Join(tmp, "ops.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	const token = "test-daemon-bearer-token-256bit"
	bus := eventbus.New()
	gw, err := gateway.New(ctx, st, bus)
	if err != nil {
		t.Fatalf("gateway.New: %v", err)
	}
	gate := policy.NewApprovalGate(st, bus, 5*time.Second)
	mcpSrv := mcp.New("0.2.0-test", token, wsDir, st, gate)
	sched := scheduler.New(st, bus, time.Second)
	srv := New(token, st, bus, gw, gate, mcpSrv, sched)

	ctrlTS := httptest.NewServer(srv.ControlHandler())
	t.Cleanup(ctrlTS.Close)
	gwTS := httptest.NewServer(srv.GatewayHandler())
	t.Cleanup(gwTS.Close)

	return srv, ctrlTS, gwTS, token, wsDir
}

func callMCPTool(t *testing.T, mcpURL, token, sessionID, toolName string, args map[string]any) (int, map[string]any) {
	t.Helper()
	payload := map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      toolName,
			"arguments": args,
		},
	}
	b, _ := json.Marshal(payload)
	req, _ := http.NewRequest(http.MethodPost, mcpURL, bytes.NewReader(b))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if sessionID != "" {
		req.Header.Set(mcp.SessionIDHeader, sessionID)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("MCP POST %s: %v", toolName, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	var out map[string]any
	_ = json.Unmarshal(raw, &out)
	return resp.StatusCode, out
}

func TestE2EMCPHITLApprovalAllowAndDenyWithWSAndAudit(t *testing.T) {
	_, ctrlTS, gwTS, token, wsDir := setupE2EServer(t)

	// 0. Verify unauthenticated API requests are rejected with 401.
	resp, err := http.Get(ctrlTS.URL + "/api/profiles")
	if err != nil {
		t.Fatalf("GET /api/profiles: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", resp.StatusCode)
	}

	// 1. Verify VM virtual gateway listener does NOT expose /api/* or /ws!
	gwResp, err := http.Get(gwTS.URL + "/api/profiles")
	if err != nil {
		t.Fatalf("GET gateway /api/profiles: %v", err)
	}
	gwResp.Body.Close()
	if gwResp.StatusCode != http.StatusNotFound {
		t.Fatalf("VM gateway must not expose /api/*, got status %d", gwResp.StatusCode)
	}

	// 2. Create session via REST API.
	sessReq, _ := http.NewRequest(http.MethodPost, ctrlTS.URL+"/api/sessions",
		strings.NewReader(`{"id":"sess-e2e","title":"E2E Cowork","workspaceDir":`+jsonString(wsDir)+`}`))
	sessReq.Header.Set("Authorization", "Bearer "+token)
	sessResp, err := http.DefaultClient.Do(sessReq)
	if err != nil || sessResp.StatusCode != http.StatusOK {
		t.Fatalf("create session: err=%v status=%v", err, sessResp)
	}
	sessResp.Body.Close()

	// 3. Connect authenticated WebSocket client to receive approval.requested events.
	wsURL := "ws" + strings.TrimPrefix(ctrlTS.URL, "http") + "/ws?token=" + token
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	wsConn, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatalf("websocket.Dial: %v", err)
	}
	defer wsConn.CloseNow()

	wsEvents := make(chan eventbus.Event, 32)
	go func() {
		for {
			_, data, err := wsConn.Read(ctx)
			if err != nil {
				return
			}
			var ev eventbus.Event
			if json.Unmarshal(data, &ev) == nil {
				wsEvents <- ev
			}
		}
	}()

	// 4. Call ReadOnly MCP tools (navis_workspace_info, navis_list_outputs, navis_read_context, ops_cluster_health).
	mcpURL := ctrlTS.URL + "/mcp"
	for _, tc := range []struct {
		tool string
		args map[string]any
		want string
	}{
		{"navis_workspace_info", map[string]any{}, "outputsCount"},
		{"navis_list_outputs", map[string]any{}, "report.md"},
		{"navis_read_context", map[string]any{"path": "context.md"}, "Navis Cowork Context"},
		{"ops_cluster_health", map[string]any{"namespace": "prod"}, "CrashLoopBackOff"},
	} {
		code, body := callMCPTool(t, mcpURL, token, "sess-e2e", tc.tool, tc.args)
		raw, _ := json.Marshal(body)
		if code != http.StatusOK || !strings.Contains(string(raw), tc.want) {
			t.Fatalf("MCP tool %s failed (code=%d): %s", tc.tool, code, raw)
		}
	}

	// Verify path traversal is blocked in navis_read_context.
	_, travBody := callMCPTool(t, mcpURL, token, "sess-e2e", "navis_read_context", map[string]any{"path": "../outside.txt"})
	travJSON, _ := json.Marshal(travBody)
	if strings.Contains(string(travJSON), "SECRET") || !strings.Contains(string(travJSON), "escapes") {
		t.Fatalf("expected path traversal rejection, got: %s", travJSON)
	}

	// 5. Call Mutating MCP tool ops_apply_manifest -> blocks until UI approves via REST!
	waitForApprovalID := func() string {
		for {
			select {
			case ev := <-wsEvents:
				if ev.Type == eventbus.EventApprovalRequested {
					m, _ := ev.Payload.(map[string]any)
					if id, ok := m["id"].(string); ok && id != "" {
						return id
					}
				}
			case <-ctx.Done():
				t.Fatal("timed out waiting for approval.requested WS event")
			}
		}
	}

	decideApproval := func(id, decision, note string) {
		req, _ := http.NewRequest(http.MethodPost, ctrlTS.URL+"/api/approvals/"+id+"/decide",
			strings.NewReader(`{"decision":"`+decision+`","note":"`+note+`"}`))
		req.Header.Set("Authorization", "Bearer "+token)
		r, err := http.DefaultClient.Do(req)
		if err != nil || r.StatusCode != http.StatusOK {
			t.Fatalf("decideApproval(%s,%s): err=%v resp=%v", id, decision, err, r)
		}
		r.Body.Close()
	}

	// 5a. Allow flow
	allowResCh := make(chan map[string]any, 1)
	go func() {
		_, body := callMCPTool(t, mcpURL, token, "sess-e2e", "ops_apply_manifest", map[string]any{
			"cluster":   "prod-us",
			"namespace": "payments",
			"manifest":  "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: demo\n",
		})
		allowResCh <- body
	}()

	aprAllowID := waitForApprovalID()
	decideApproval(aprAllowID, "allow", "approved by operator")

	allowBody := <-allowResCh
	allowJSON, _ := json.Marshal(allowBody)
	if !strings.Contains(string(allowJSON), "prod-us/payments") || strings.Contains(string(allowJSON), `"isError":true`) {
		t.Fatalf("expected allowed ops_apply_manifest result, got: %s", allowJSON)
	}

	// 5b. Deny flow
	denyResCh := make(chan map[string]any, 1)
	go func() {
		_, body := callMCPTool(t, mcpURL, token, "sess-e2e", "ops_apply_manifest", map[string]any{
			"cluster":   "prod-us",
			"namespace": "payments",
			"manifest":  "apiVersion: v1\nkind: Secret\n",
		})
		denyResCh <- body
	}()

	aprDenyID := waitForApprovalID()
	decideApproval(aprDenyID, "deny", "rejected by operator")

	denyBody := <-denyResCh
	denyJSON, _ := json.Marshal(denyBody)
	if !strings.Contains(string(denyJSON), "denied by user") {
		t.Fatalf("expected denied error for ops_apply_manifest, got: %s", denyJSON)
	}

	// 6. Verify audit logs persisted every call (including allow and deny).
	auditReq, _ := http.NewRequest(http.MethodGet, ctrlTS.URL+"/api/audit?sessionId=sess-e2e", nil)
	auditReq.Header.Set("Authorization", "Bearer "+token)
	auditResp, err := http.DefaultClient.Do(auditReq)
	if err != nil {
		t.Fatalf("GET /api/audit: %v", err)
	}
	defer auditResp.Body.Close()
	var auditPayload struct {
		AuditLogs []store.AuditLog `json:"auditLogs"`
	}
	if err := json.NewDecoder(auditResp.Body).Decode(&auditPayload); err != nil {
		t.Fatalf("decode audit: %v", err)
	}
	if len(auditPayload.AuditLogs) < 7 {
		t.Fatalf("expected >=7 audit log entries, got %d", len(auditPayload.AuditLogs))
	}
	sawAllow, sawDeny := false, false
	for _, l := range auditPayload.AuditLogs {
		if l.ToolName == "ops_apply_manifest" && l.Decision == "allow" {
			sawAllow = true
		}
		if l.ToolName == "ops_apply_manifest" && l.Decision == "deny" {
			sawDeny = true
		}
	}
	if !sawAllow || !sawDeny {
		t.Fatalf("expected both allow and deny audit entries, got allow=%v deny=%v", sawAllow, sawDeny)
	}
}

func jsonString(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

package mcp_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/mcp"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/policy"
)

// decodeMCPHTTPResponse decodes either a Streamable HTTP SSE (text/event-stream)
// response or an application/json fallback response into dst.
func decodeMCPHTTPResponse(contentType string, body []byte, dst any) error {
	if strings.Contains(strings.ToLower(contentType), "text/event-stream") {
		var payloads []string
		var dataLines []string
		flush := func() {
			if len(dataLines) == 0 {
				return
			}
			payloads = append(payloads, strings.Join(dataLines, "\n"))
			dataLines = nil
		}
		for _, rawLine := range strings.Split(string(body), "\n") {
			line := strings.TrimRight(rawLine, "\r")
			if line == "" {
				flush()
				continue
			}
			if strings.HasPrefix(line, ":") {
				continue
			}
			if v, ok := strings.CutPrefix(line, "data:"); ok {
				dataLines = append(dataLines, strings.TrimPrefix(v, " "))
			}
		}
		flush()
		for i := len(payloads) - 1; i >= 0; i-- {
			p := strings.TrimSpace(payloads[i])
			if p == "" {
				continue
			}
			if err := json.Unmarshal([]byte(p), dst); err == nil {
				return nil
			}
		}
		return fmt.Errorf("no valid JSON-RPC payload found in SSE stream: %s", string(body))
	}
	return json.Unmarshal(body, dst)
}

func TestBuiltInMcpRejectsUnauthorizedAndExcludesMockTools(t *testing.T) {
	gate := policy.NewApprovalGate(nil, eventbus.New(), 5*time.Second)
	srv := mcp.New("0.2.0", "secret-token", t.TempDir(), nil, gate)
	handler := srv.Handler()

	// 1. Unauthenticated or bad Bearer token must fail with 401.
	for _, authHeader := range []string{"", "Bearer wrong-token"} {
		req := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewReader([]byte(`{}`)))
		if authHeader != "" {
			req.Header.Set("Authorization", authHeader)
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("authHeader=%q expected 401, got %d", authHeader, rec.Code)
		}
	}

	// 2. Authenticated tools/list must match the exact production workspace allowlist.
	payload, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/list",
		"params":  map[string]any{},
	})
	req := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewReader(payload))
	req.Header.Set("Authorization", "Bearer secret-token")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("tools/list expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	ct := rec.Header().Get("Content-Type")
	if !strings.Contains(strings.ToLower(ct), "text/event-stream") {
		t.Fatalf("expected /mcp to respond with text/event-stream for SSE keep-alive, got Content-Type=%q (body=%s)", ct, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "data:") {
		t.Fatalf("expected SSE data: frame in /mcp response, got: %s", rec.Body.String())
	}

	var resp struct {
		Result struct {
			Tools []struct {
				Name string `json:"name"`
			} `json:"tools"`
		} `json:"result"`
	}
	if err := decodeMCPHTTPResponse(ct, rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("decode tools/list response: %v (body=%s)", err, rec.Body.String())
	}

	got := make([]string, 0, len(resp.Result.Tools))
	for _, tool := range resp.Result.Tools {
		got = append(got, tool.Name)
	}
	slices.Sort(got)

	want := []string{"navis_list_outputs", "navis_read_context", "navis_workspace_info"}
	if !slices.Equal(got, want) {
		t.Fatalf("built-in MCP tools mismatch: got=%v want=%v", got, want)
	}

	banned := []string{
		"k8s_get_pods",
		"k8s_get_events",
		"k8s_restart_deployment",
		"ssh_exec_readonly",
		"ops_cluster_health",
		"ops_apply_manifest",
	}
	for _, b := range banned {
		if slices.Contains(got, b) {
			t.Fatalf("banned mock tool %q appeared in production MCP tools/list", b)
		}
	}
}

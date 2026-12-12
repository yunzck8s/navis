package harness_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/yunzck8s/navis/internal/harness"
	"github.com/yunzck8s/navis/internal/llmproxy"
	"github.com/yunzck8s/navis/internal/mcp"
	"github.com/yunzck8s/navis/internal/testutil/fakellm"
)

// TestClaudeViaLLMProxyToolLoop proves that Runner routes the real `claude`
// CLI through llmproxy, injects the real upstream key only inside the gateway,
// never exposes it to the child process or ~/.claude/settings.json, and
// executes an MCP tool loop cleanly.
func TestClaudeViaLLMProxyToolLoop(t *testing.T) {
	requireClaude(t)
	t.Setenv("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1")
	before := claudeSettings()

	const realSecret = "sk-deepseek-super-secret-do-not-leak"

	llm := (&fakellm.Anthropic{
		Tool:      "mcp__navis__mock_list_pods",
		ToolInput: `{"namespace":"prod"}`,
		FinalText: "worker-5d8b-prod-q9w1z is in CrashLoopBackOff.",
	}).Start()
	defer llm.Close()

	srv, err := mcp.New("e2e")
	if err != nil {
		t.Fatal(err)
	}
	gw := llmproxy.New(llmproxy.DefaultPresets()...)
	gw.Configure("deepseek", llm.URL(), realSecret, "deepseek-chat")

	mux := http.NewServeMux()
	mux.Handle("/mcp", srv.Handler())
	mux.Handle("/proxy/", gw.Handler())
	ts := httptest.NewServer(mux)
	defer ts.Close()

	addr := strings.TrimPrefix(ts.URL, "http://")
	runner := &harness.Runner{
		MCP:           harness.MCPEndpoint{URL: ts.URL + "/mcp", Token: srv.Token()},
		Proxy:         gw,
		ProxyBaseAddr: addr,
	}

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	var events []harness.Event
	err = runner.Run(ctx, "claude", "deepseek", prompt, func(e harness.Event) {
		events = append(events, e)
		t.Logf("%-11s %s%s%s %s", e.Kind, e.Tool, e.Text, e.Output, e.MCPStatus)
	})
	if err != nil {
		t.Fatal(err)
	}

	if final := assertToolLoop(t, events); !strings.Contains(final, "worker") {
		t.Errorf("final = %q", final)
	}
	headers := llm.AuthHeaders()
	if len(headers) == 0 {
		t.Fatal("upstream fakellm received no requests")
	}
	for i, h := range headers {
		if h != realSecret {
			t.Fatalf("upstream auth header[%d] = %q, want %q", i, h, realSecret)
		}
	}
	for _, ev := range events {
		if strings.Contains(ev.Text, realSecret) || strings.Contains(ev.Output, realSecret) {
			t.Fatal("real API key leaked into harness events")
		}
	}
	if string(before) != string(claudeSettings()) {
		t.Error("~/.claude/settings.json changed")
	}
}

// TestClaudeViaLLMProxyLive tests a real domestic Anthropic-compatible endpoint
// through llmproxy + Claude Code. Opt-in: NAVIS_E2E_LLMPROXY=1 with one of
// DEEPSEEK_API_KEY, MOONSHOT_API_KEY, or ZHIPU_API_KEY set.
func TestClaudeViaLLMProxyLive(t *testing.T) {
	if os.Getenv("NAVIS_E2E_LLMPROXY") != "1" {
		t.Skip("set NAVIS_E2E_LLMPROXY=1 to run against a real domestic model")
	}
	requireClaude(t)

	var profileID, apiKey string
	for _, c := range []struct{ id, env string }{
		{"deepseek", "DEEPSEEK_API_KEY"},
		{"kimi", "MOONSHOT_API_KEY"},
		{"zhipu", "ZHIPU_API_KEY"},
	} {
		if v := os.Getenv(c.env); v != "" {
			profileID, apiKey = c.id, v
			break
		}
	}
	if apiKey == "" {
		t.Skip("no domestic API key set (DEEPSEEK_API_KEY / MOONSHOT_API_KEY / ZHIPU_API_KEY)")
	}

	srv, err := mcp.New("e2e")
	if err != nil {
		t.Fatal(err)
	}
	gw := llmproxy.New(llmproxy.DefaultPresets()...)
	gw.Configure(profileID, "", apiKey, "")

	mux := http.NewServeMux()
	mux.Handle("/mcp", srv.Handler())
	mux.Handle("/proxy/", gw.Handler())
	ts := httptest.NewServer(mux)
	defer ts.Close()

	runner := &harness.Runner{
		MCP:           harness.MCPEndpoint{URL: ts.URL + "/mcp", Token: srv.Token()},
		Proxy:         gw,
		ProxyBaseAddr: strings.TrimPrefix(ts.URL, "http://"),
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	var events []harness.Event
	if err := runner.Run(ctx, "claude", profileID, prompt, func(e harness.Event) {
		events = append(events, e)
	}); err != nil {
		t.Fatal(err)
	}
	if final := assertToolLoop(t, events); !strings.Contains(final, "worker") {
		t.Errorf("final = %q", final)
	}
}

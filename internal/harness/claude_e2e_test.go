package harness_test

import (
	"context"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yunzck8s/navis/internal/harness"
	"github.com/yunzck8s/navis/internal/mcp"
	"github.com/yunzck8s/navis/internal/testutil/fakellm"
)

const prompt = "Use the mock_list_pods tool for namespace prod and tell me which pod is unhealthy. Answer in one sentence."

func requireClaude(t *testing.T) {
	if _, err := exec.LookPath("claude"); err != nil {
		t.Skip("claude CLI not installed")
	}
}

func claudeSettings() []byte {
	b, _ := os.ReadFile(filepath.Join(os.Getenv("USERPROFILE")+os.Getenv("HOME"), ".claude", "settings.json"))
	return b
}

func runClaude(t *testing.T, env []string) []harness.Event {
	t.Helper()
	srv, err := mcp.New("e2e")
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	c := &harness.Claude{MCP: harness.MCPEndpoint{URL: ts.URL, Token: srv.Token()}, Env: env}
	var events []harness.Event
	err = c.Run(ctx, prompt, func(e harness.Event) {
		events = append(events, e)
		t.Logf("%-11s %s%s%s %s", e.Kind, e.Tool, e.Text, e.Output, e.MCPStatus)
	})
	if err != nil {
		t.Fatal(err)
	}
	return events
}

// assertToolLoop checks: navis MCP connected, tool called, result returned, final answer.
func assertToolLoop(t *testing.T, events []harness.Event) string {
	t.Helper()
	var connected, called, returned bool
	var final string
	for _, e := range events {
		switch e.Kind {
		case harness.KindSession:
			connected = e.MCPStatus == "connected"
		case harness.KindToolCall:
			called = called || e.Tool == "mcp__navis__mock_list_pods"
		case harness.KindToolResult:
			returned = returned || strings.Contains(e.Output, "CrashLoopBackOff")
		case harness.KindDone:
			final = e.Text
		}
	}
	if !connected || !called || !returned || final == "" {
		t.Fatalf("tool loop incomplete: mcpConnected=%v called=%v returned=%v final=%q", connected, called, returned, final)
	}
	return final
}

// TestClaudeCLIToolLoop drives the real claude CLI against the Navis MCP
// server with a scripted model endpoint: no credentials, deterministic.
func TestClaudeCLIToolLoop(t *testing.T) {
	requireClaude(t)
	before := claudeSettings()
	llm := (&fakellm.Anthropic{
		Tool:      "mcp__navis__mock_list_pods",
		ToolInput: `{"namespace":"prod"}`,
		FinalText: "worker-5d8b-prod-q9w1z is in CrashLoopBackOff.",
	}).Start()
	defer llm.Close()

	events := runClaude(t, []string{
		"ANTHROPIC_BASE_URL=" + llm.URL(),
		"ANTHROPIC_AUTH_TOKEN=fake-session-token",
		"ANTHROPIC_API_KEY=",
		"CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1",
	})
	if final := assertToolLoop(t, events); !strings.Contains(final, "worker") {
		t.Errorf("final = %q", final)
	}
	// The model saw the tool result Navis returned.
	var sawResult bool
	for _, r := range llm.Requests() {
		sawResult = sawResult || (strings.Contains(r, `"tool_result"`) && strings.Contains(r, "CrashLoopBackOff"))
	}
	if !sawResult {
		t.Error("model never received the mock_list_pods result")
	}
	if string(before) != string(claudeSettings()) {
		t.Error("~/.claude/settings.json changed")
	}
}

// TestClaudeRealModel uses the developer's own Claude credentials.
// Opt-in: NAVIS_E2E_CLAUDE=1.
func TestClaudeRealModel(t *testing.T) {
	if os.Getenv("NAVIS_E2E_CLAUDE") != "1" {
		t.Skip("set NAVIS_E2E_CLAUDE=1 to run against a real model")
	}
	requireClaude(t)
	if final := assertToolLoop(t, runClaude(t, nil)); !strings.Contains(final, "worker") {
		t.Errorf("final answer should name the crashing worker pod: %q", final)
	}
}

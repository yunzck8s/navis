package harness_test

import (
	"context"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/yunzck8s/navis/internal/harness"
	"github.com/yunzck8s/navis/internal/mcp"
	"github.com/yunzck8s/navis/internal/testutil/fakellm"
)

func codexConfigPath() string {
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".codex", "config.toml")
}

func runCodex(t *testing.T, model string, env, overrides []string) []harness.Event {
	t.Helper()
	srv, err := mcp.New("e2e")
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv.Handler())
	defer ts.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	c := &harness.Codex{
		MCP:             harness.MCPEndpoint{URL: ts.URL, Token: srv.Token()},
		Model:           model,
		Env:             env,
		ConfigOverrides: overrides,
	}
	var events []harness.Event
	err = c.Run(ctx, prompt, func(e harness.Event) {
		events = append(events, e)
		t.Logf("%-11s %s%s%s %s", e.Kind, e.Tool, e.Text, e.Output, e.MCPStatus)
	})
	if errors.Is(err, harness.ErrCodexNotFound) {
		t.Skip(err)
	}
	if err != nil {
		t.Fatal(err)
	}
	return events
}

// TestCodexCLIToolLoop drives the real codex app-server binary against Navis'
// MCP server with a scripted OpenAI Responses endpoint: deterministic, no creds.
func TestCodexCLIToolLoop(t *testing.T) {
	if _, err := harness.FindCodex(""); err != nil {
		t.Skip(err)
	}
	before, _ := os.ReadFile(codexConfigPath())

	llm := (&fakellm.OpenAIResponses{
		ToolSuffix: "mock_list_pods",
		ToolArgs:   `{"namespace":"prod"}`,
		FinalText:  "worker-5d8b-prod-q9w1z is in CrashLoopBackOff.",
	}).Start()
	defer llm.Close()

	codexHome := t.TempDir()
	events := runCodex(t, "gpt-5-codex",
		[]string{
			"CODEX_HOME=" + codexHome,
			"OPENAI_API_KEY=fake-codex-key",
		},
		[]string{
			`model_provider="navis_test"`,
			`model_providers.navis_test.name="navis_test"`,
			`model_providers.navis_test.base_url=` + strconv.Quote(llm.URL()),
			`model_providers.navis_test.wire_api="responses"`,
			`model_providers.navis_test.env_key="OPENAI_API_KEY"`,
		},
	)

	if final := assertToolLoop(t, events); !strings.Contains(final, "worker") {
		t.Errorf("final = %q", final)
	}
	var sawResult bool
	for _, r := range llm.Requests() {
		sawResult = sawResult || (strings.Contains(r, `"function_call_output"`) && strings.Contains(r, "CrashLoopBackOff"))
	}
	if !sawResult {
		t.Error("model never received the mock_list_pods result")
	}
	after, _ := os.ReadFile(codexConfigPath())
	if string(before) != string(after) {
		t.Error("~/.codex/config.toml changed")
	}
}

// TestCodexRealModel uses the developer's own Codex auth.
// Opt-in: NAVIS_E2E_CODEX=1.
func TestCodexRealModel(t *testing.T) {
	if os.Getenv("NAVIS_E2E_CODEX") != "1" {
		t.Skip("set NAVIS_E2E_CODEX=1 to run against a real model")
	}
	if _, err := harness.FindCodex(""); err != nil {
		t.Skip(err)
	}
	if final := assertToolLoop(t, runCodex(t, "", nil, nil)); !strings.Contains(final, "worker") {
		t.Errorf("final answer should name the crashing worker pod: %q", final)
	}
}

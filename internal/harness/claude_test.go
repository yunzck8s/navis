package harness

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
)

func parseAll(lines ...string) []Event {
	st := &lineState{}
	var out []Event
	for _, l := range lines {
		out = append(out, claudeEvents([]byte(l), st)...)
	}
	return out
}

func TestClaudeEventsToolLoop(t *testing.T) {
	evs := parseAll(
		`{"type":"system","subtype":"init","session_id":"s1","model":"claude-x","mcp_servers":[{"name":"navis","status":"connected"}]}`,
		`{"type":"stream_event","event":{"type":"message_start"}}`,
		`{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"mcp__navis__mock_list_pods","input":{"namespace":"prod"}}]}}`,
		`{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":[{"type":"text","text":"{\"pods\":[]}"}]}]}}`,
		`{"type":"stream_event","event":{"type":"message_start"}}`,
		`{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hel"}}}`,
		`{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"lo"}}}`,
		`{"type":"assistant","message":{"content":[{"type":"text","text":"Hello"}]}}`,
		`{"type":"result","subtype":"success","result":"Hello","duration_ms":1234,"total_cost_usd":0.01,"is_error":false}`,
		`not json`,
	)
	var kinds []string
	for _, e := range evs {
		kinds = append(kinds, e.Kind)
	}
	want := "session tool_call tool_result text_delta text_delta done"
	if got := strings.Join(kinds, " "); got != want {
		t.Fatalf("kinds = %q, want %q (full assistant text must not duplicate streamed deltas)", got, want)
	}
	if evs[0].MCPStatus != "connected" || evs[0].Model != "claude-x" {
		t.Fatalf("session = %+v", evs[0])
	}
	if evs[1].Tool != "mcp__navis__mock_list_pods" || string(evs[1].Input) != `{"namespace":"prod"}` {
		t.Fatalf("tool_call = %+v", evs[1])
	}
	if evs[2].ToolID != "t1" || evs[2].Output != `{"pods":[]}` {
		t.Fatalf("tool_result = %+v", evs[2])
	}
	if evs[5].DurationMs != 1234 || evs[5].Text != "Hello" {
		t.Fatalf("done = %+v", evs[5])
	}
}

func TestClaudeEventsTextWithoutDeltas(t *testing.T) {
	evs := parseAll(`{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}`)
	if len(evs) != 1 || evs[0].Kind != KindText || evs[0].Text != "hi" {
		t.Fatalf("events = %+v", evs)
	}
}

func TestClaudeMCPConfig(t *testing.T) {
	var cfg struct {
		MCPServers map[string]struct {
			Type    string            `json:"type"`
			URL     string            `json:"url"`
			Headers map[string]string `json:"headers"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal(claudeMCPConfig(MCPEndpoint{URL: "http://127.0.0.1:1/mcp", Token: "tok"}), &cfg); err != nil {
		t.Fatal(err)
	}
	n := cfg.MCPServers["navis"]
	if n.Type != "http" || n.URL != "http://127.0.0.1:1/mcp" || n.Headers["Authorization"] != "Bearer tok" {
		t.Fatalf("config = %+v", cfg)
	}
}

func TestClaudeNotFound(t *testing.T) {
	t.Setenv("PATH", "")
	t.Setenv("PATHEXT", "")
	err := (&Claude{}).Run(context.Background(), "hi", func(Event) {})
	if !errors.Is(err, ErrClaudeNotFound) {
		t.Fatalf("err = %v, want ErrClaudeNotFound", err)
	}
}

func TestMergeEnv(t *testing.T) {
	base := []string{"Path=/usr/bin", "ANTHROPIC_API_KEY=host-secret", "KEEP=1"}
	overrides := []string{"anthropic_api_key=", "ANTHROPIC_BASE_URL=http://127.0.0.1:9999", "path=/custom/bin"}
	got := mergeEnv(base, overrides)
	want := []string{"path=/custom/bin", "KEEP=1", "ANTHROPIC_BASE_URL=http://127.0.0.1:9999"}
	if !slices.Equal(got, want) {
		t.Fatalf("mergeEnv = %v, want %v", got, want)
	}
}

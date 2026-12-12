package harness

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func parseCodexAll(msgs ...struct {
	method string
	params string
}) []Event {
	st := &codexState{}
	var out []Event
	for _, m := range msgs {
		out = append(out, codexNotification(m.method, json.RawMessage(m.params), st)...)
	}
	return out
}

func TestCodexNotificationsToolLoop(t *testing.T) {
	evs := parseCodexAll(
		struct{ method, params string }{"item/reasoning/summaryTextDelta", `{"delta":"Checking pods..."}`},
		struct{ method, params string }{"item/started", `{"item":{"type":"mcpToolCall","id":"call_1","server":"navis","tool":"mock_list_pods","arguments":{"namespace":"prod"},"status":"inProgress"}}`},
		struct{ method, params string }{"item/completed", `{"item":{"type":"mcpToolCall","id":"call_1","server":"navis","tool":"mock_list_pods","arguments":{"namespace":"prod"},"status":"completed","result":{"content":[{"type":"text","text":"{\"pods\":[]}"}]}}}`},
		struct{ method, params string }{"item/started", `{"item":{"type":"agentMessage","id":"msg_1","text":""}}`},
		struct{ method, params string }{"item/agentMessage/delta", `{"delta":"Hel"}`},
		struct{ method, params string }{"item/agentMessage/delta", `{"delta":"lo"}`},
		struct{ method, params string }{"item/completed", `{"item":{"type":"agentMessage","id":"msg_1","text":"Hello"}}`},
		struct{ method, params string }{"turn/completed", `{"turn":{"id":"t1","status":"completed","durationMs":450,"items":[]}}`},
	)
	var kinds []string
	for _, e := range evs {
		kinds = append(kinds, e.Kind)
	}
	want := "thinking tool_call tool_result text_delta text_delta done"
	if got := strings.Join(kinds, " "); got != want {
		t.Fatalf("kinds = %q, want %q", got, want)
	}
	if evs[1].Tool != "mcp__navis__mock_list_pods" || string(evs[1].Input) != `{"namespace":"prod"}` {
		t.Fatalf("tool_call = %+v", evs[1])
	}
	if evs[2].ToolID != "call_1" || evs[2].Output != `{"pods":[]}` {
		t.Fatalf("tool_result = %+v", evs[2])
	}
	if evs[5].DurationMs != 450 || evs[5].Text != "Hello" || evs[5].IsError {
		t.Fatalf("done = %+v", evs[5])
	}
}

func TestCodexNotificationsTextWithoutDeltasAndError(t *testing.T) {
	evs := parseCodexAll(
		struct{ method, params string }{"item/started", `{"item":{"type":"agentMessage","id":"msg_1","text":""}}`},
		struct{ method, params string }{"item/completed", `{"item":{"type":"agentMessage","id":"msg_1","text":"hi"}}`},
		struct{ method, params string }{"error", `{"willRetry":true,"error":{"message":"transient"}}`},
		struct{ method, params string }{"error", `{"willRetry":false,"error":{"message":"fatal"}}`},
		struct{ method, params string }{"turn/completed", `{"turn":{"id":"t1","status":"failed","error":{"message":"failed turn"},"items":[]}}`},
	)
	if len(evs) != 4 || evs[0].Kind != KindText || evs[1].Text != "fatal" || !evs[3].IsError {
		t.Fatalf("events = %+v", evs)
	}
}

func TestCodexNotFound(t *testing.T) {
	empty := t.TempDir()
	t.Setenv("NAVIS_CODEX_BIN", "")
	t.Setenv("PATH", "")
	t.Setenv("PATHEXT", "")
	t.Setenv("USERPROFILE", empty)
	t.Setenv("HOME", empty)
	err := (&Codex{}).Run(context.Background(), "hi", func(Event) {})
	if !errors.Is(err, ErrCodexNotFound) {
		t.Fatalf("err = %v, want ErrCodexNotFound", err)
	}
}

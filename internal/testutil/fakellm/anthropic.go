// Package fakellm is a scripted Anthropic Messages API used to drive real
// harness CLIs (Claude Code) deterministically in tests without credentials.
package fakellm

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
)

// Anthropic scripts a two-step tool loop: the first turn calls Tool with
// ToolInput; once a tool_result is present, it answers with FinalText.
type Anthropic struct {
	Tool      string
	ToolInput string // JSON object
	FinalText string

	mu       sync.Mutex
	requests []string
	auth     []string
	srv      *httptest.Server
}

// Start serves on a random loopback port.
func (a *Anthropic) Start() *Anthropic {
	a.srv = httptest.NewServer(http.HandlerFunc(a.serve))
	return a
}

func (a *Anthropic) URL() string { return a.srv.URL }
func (a *Anthropic) Close()      { a.srv.Close() }

// Requests returns the raw /v1/messages request bodies received.
func (a *Anthropic) Requests() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]string(nil), a.requests...)
}

// AuthHeaders returns the credential seen on each request (x-api-key or bearer).
func (a *Anthropic) AuthHeaders() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]string(nil), a.auth...)
}

func (a *Anthropic) serve(w http.ResponseWriter, r *http.Request) {
	if !strings.HasSuffix(r.URL.Path, "/v1/messages") {
		http.NotFound(w, r)
		return
	}
	body, _ := io.ReadAll(r.Body)
	auth := r.Header.Get("x-api-key")
	if auth == "" {
		auth = strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	}
	a.mu.Lock()
	a.requests = append(a.requests, string(body))
	a.auth = append(a.auth, auth)
	a.mu.Unlock()

	var req struct {
		Stream bool `json:"stream"`
		Tools  []struct {
			Name string `json:"name"`
		} `json:"tools"`
	}
	_ = json.Unmarshal(body, &req)
	offersTool := false
	for _, t := range req.Tools {
		offersTool = offersTool || t.Name == a.Tool
	}

	var blocks []map[string]any
	stop := "end_turn"
	switch {
	case strings.Contains(string(body), `"tool_result"`):
		blocks = []map[string]any{{"type": "text", "text": a.FinalText}}
	case offersTool:
		blocks = []map[string]any{{"type": "tool_use", "id": "toolu_navis_1", "name": a.Tool, "input": json.RawMessage(a.ToolInput)}}
		stop = "tool_use"
	default:
		// Side requests (titles, summaries…) get a plain answer.
		blocks = []map[string]any{{"type": "text", "text": "ok"}}
	}

	if !req.Stream {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"id": "msg_fake", "type": "message", "role": "assistant", "model": "fake-model",
			"content": blocks, "stop_reason": stop,
			"usage": map[string]int{"input_tokens": 10, "output_tokens": 5},
		})
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	send := func(event string, data any) {
		b, _ := json.Marshal(data)
		fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, b)
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
	}
	send("message_start", map[string]any{"type": "message_start", "message": map[string]any{
		"id": "msg_fake", "type": "message", "role": "assistant", "model": "fake-model", "content": []any{},
		"stop_reason": nil, "usage": map[string]int{"input_tokens": 10, "output_tokens": 1},
	}})
	for i, b := range blocks {
		switch b["type"] {
		case "text":
			send("content_block_start", map[string]any{"type": "content_block_start", "index": i, "content_block": map[string]any{"type": "text", "text": ""}})
			send("content_block_delta", map[string]any{"type": "content_block_delta", "index": i, "delta": map[string]any{"type": "text_delta", "text": b["text"]}})
		case "tool_use":
			send("content_block_start", map[string]any{"type": "content_block_start", "index": i, "content_block": map[string]any{"type": "tool_use", "id": b["id"], "name": b["name"], "input": map[string]any{}}})
			send("content_block_delta", map[string]any{"type": "content_block_delta", "index": i, "delta": map[string]any{"type": "input_json_delta", "partial_json": a.ToolInput}})
		}
		send("content_block_stop", map[string]any{"type": "content_block_stop", "index": i})
	}
	send("message_delta", map[string]any{"type": "message_delta", "delta": map[string]any{"stop_reason": stop}, "usage": map[string]int{"output_tokens": 5}})
	send("message_stop", map[string]any{"type": "message_stop"})
}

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

// OpenAIResponses is a scripted OpenAI Responses API (/responses) server for
// deterministic real-CLI Codex tests.
type OpenAIResponses struct {
	ToolSuffix string // e.g. "mock_list_pods"
	ToolArgs   string // JSON object string
	FinalText  string

	mu       sync.Mutex
	requests []string
	srv      *httptest.Server
}

func (o *OpenAIResponses) Start() *OpenAIResponses {
	o.srv = httptest.NewServer(http.HandlerFunc(o.serve))
	return o
}

func (o *OpenAIResponses) URL() string { return o.srv.URL }
func (o *OpenAIResponses) Close()      { o.srv.Close() }

func (o *OpenAIResponses) Requests() []string {
	o.mu.Lock()
	defer o.mu.Unlock()
	return append([]string(nil), o.requests...)
}

func (o *OpenAIResponses) serve(w http.ResponseWriter, r *http.Request) {
	if !strings.HasSuffix(r.URL.Path, "/responses") {
		http.NotFound(w, r)
		return
	}
	body, _ := io.ReadAll(r.Body)
	o.mu.Lock()
	o.requests = append(o.requests, string(body))
	o.mu.Unlock()

	var req struct {
		Model string `json:"model"`
		Tools []struct {
			Type  string `json:"type"`
			Name  string `json:"name"`
			Tools []struct {
				Name string `json:"name"`
			} `json:"tools"`
		} `json:"tools"`
	}
	_ = json.Unmarshal(body, &req)
	model := req.Model
	if model == "" {
		model = "gpt-5-codex"
	}

	toolName, toolNS := "", ""
	for _, t := range req.Tools {
		if t.Type == "namespace" {
			for _, sub := range t.Tools {
				if sub.Name == o.ToolSuffix || strings.HasSuffix(sub.Name, "__"+o.ToolSuffix) {
					toolNS = t.Name
					toolName = sub.Name
					break
				}
			}
			if toolName != "" {
				break
			}
		} else if t.Name == o.ToolSuffix || strings.HasSuffix(t.Name, "__"+o.ToolSuffix) {
			toolName = t.Name
			break
		}
	}

	var output []map[string]any
	msgText := ""
	switch {
	case strings.Contains(string(body), `"function_call_output"`):
		msgText = o.FinalText
		output = []map[string]any{{
			"id":     "msg_navis_1",
			"type":   "message",
			"status": "completed",
			"role":   "assistant",
			"content": []map[string]any{{
				"type":        "output_text",
				"text":        msgText,
				"annotations": []any{},
			}},
		}}
	case toolName != "":
		fc := map[string]any{
			"id":        "fc_navis_1",
			"type":      "function_call",
			"status":    "completed",
			"call_id":   "call_navis_1",
			"name":      toolName,
			"arguments": o.ToolArgs,
		}
		if toolNS != "" {
			fc["namespace"] = toolNS
		}
		output = []map[string]any{fc}
	default:
		msgText = "no matching tool offered"
		output = []map[string]any{{
			"id":     "msg_navis_1",
			"type":   "message",
			"status": "completed",
			"role":   "assistant",
			"content": []map[string]any{{
				"type":        "output_text",
				"text":        msgText,
				"annotations": []any{},
			}},
		}}
	}

	w.Header().Set("Content-Type", "text/event-stream")
	send := func(event string, data any) {
		b, _ := json.Marshal(data)
		fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, b)
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
	}

	respBase := map[string]any{
		"id":     "resp_navis_1",
		"object": "response",
		"model":  model,
		"status": "in_progress",
		"output": []any{},
	}
	send("response.created", map[string]any{"type": "response.created", "response": respBase})
	send("response.in_progress", map[string]any{"type": "response.in_progress", "response": respBase})

	for idx, item := range output {
		itemCopy := make(map[string]any, len(item))
		for k, v := range item {
			itemCopy[k] = v
		}
		switch item["type"] {
		case "function_call":
			itemCopy["status"] = "in_progress"
			itemCopy["arguments"] = ""
			send("response.output_item.added", map[string]any{
				"type": "response.output_item.added", "output_index": idx, "item": itemCopy,
			})
			send("response.function_call_arguments.delta", map[string]any{
				"type": "response.function_call_arguments.delta", "item_id": item["id"], "output_index": idx, "delta": o.ToolArgs,
			})
			send("response.function_call_arguments.done", map[string]any{
				"type": "response.function_call_arguments.done", "item_id": item["id"], "output_index": idx, "arguments": o.ToolArgs,
			})
			send("response.output_item.done", map[string]any{
				"type": "response.output_item.done", "output_index": idx, "item": item,
			})
		case "message":
			itemCopy["status"] = "in_progress"
			itemCopy["content"] = []any{}
			send("response.output_item.added", map[string]any{
				"type": "response.output_item.added", "output_index": idx, "item": itemCopy,
			})
			send("response.content_part.added", map[string]any{
				"type": "response.content_part.added", "item_id": item["id"], "output_index": idx, "content_index": 0,
				"part": map[string]any{"type": "output_text", "text": "", "annotations": []any{}},
			})
			send("response.output_text.delta", map[string]any{
				"type": "response.output_text.delta", "item_id": item["id"], "output_index": idx, "content_index": 0,
				"delta": msgText,
			})
			send("response.output_text.done", map[string]any{
				"type": "response.output_text.done", "item_id": item["id"], "output_index": idx, "content_index": 0,
				"text": msgText,
			})
			send("response.content_part.done", map[string]any{
				"type": "response.content_part.done", "item_id": item["id"], "output_index": idx, "content_index": 0,
				"part": map[string]any{"type": "output_text", "text": msgText, "annotations": []any{}},
			})
			send("response.output_item.done", map[string]any{
				"type": "response.output_item.done", "output_index": idx, "item": item,
			})
		}
	}

	respDone := map[string]any{
		"id":     "resp_navis_1",
		"object": "response",
		"model":  model,
		"status": "completed",
		"output": output,
		"usage":  map[string]any{"input_tokens": 10, "output_tokens": 5, "total_tokens": 15},
	}
	send("response.completed", map[string]any{"type": "response.completed", "response": respDone})
}

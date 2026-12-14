package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

func newTestGateway(t *testing.T) (*Gateway, *store.Store, *eventbus.Bus) {
	t.Helper()
	st, err := store.Open(filepath.Join(t.TempDir(), "gw.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	bus := eventbus.New()
	gw, err := New(context.Background(), st, bus)
	if err != nil {
		t.Fatalf("gateway.New: %v", err)
	}
	return gw, st, bus
}

func TestThreeTrackPresetsAndSubscriptionZeroScrape(t *testing.T) {
	gw, st, _ := newTestGateway(t)
	ctx := context.Background()

	profiles, err := st.ListProfiles(ctx)
	if err != nil {
		t.Fatalf("ListProfiles: %v", err)
	}

	tracks := map[string]int{}
	ids := map[string]bool{}
	for _, p := range profiles {
		tracks[p.Track]++
		ids[p.ID] = true
	}
	for _, want := range []string{
		"claude-subscription", "chatgpt-codex-subscription",
		"anthropic-api", "openai-api", "deepseek", "kimi", "zhipu-glm",
		"qwen", "minimax", "openrouter", "ollama-local", "external-gateway",
	} {
		if !ids[want] {
			t.Errorf("missing expected preset %q", want)
		}
	}
	if tracks[store.TrackSubscription] < 2 || tracks[store.TrackExternalGateway] < 1 {
		t.Fatalf("unexpected track counts: %+v", tracks)
	}

	// Track 1 subscription profiles must NEVER issue proxy leases or scrape OAuth.
	for _, subID := range []string{"claude-subscription", "chatgpt-codex-subscription"} {
		_, err := gw.IssueLease(ctx, subID, "sess-1")
		if !errors.Is(err, ErrSubscriptionNativeOnly) {
			t.Fatalf("IssueLease(%s) = %v, want ErrSubscriptionNativeOnly", subID, err)
		}
	}
}

func TestAnthropicPassthroughSSEAndLeaseRevocation(t *testing.T) {
	gw, st, _ := newTestGateway(t)
	ctx := context.Background()

	const realSecret = "sk-ant-real-secret-key-999"
	var mu sync.Mutex
	var seenHeaders []string

	fakeUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seenHeaders = append(seenHeaders, r.Header.Get("x-api-key"))
		mu.Unlock()

		var req struct {
			Stream bool `json:"stream"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)

		if !req.Stream {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":          "msg_1",
				"type":        "message",
				"role":        "assistant",
				"model":       "claude-sonnet-4-20250514",
				"content":     []map[string]any{{"type": "text", "text": "hello from fake anthropic"}},
				"stop_reason": "end_turn",
				"usage":       map[string]int{"input_tokens": 120, "output_tokens": 45},
			})
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_s\",\"model\":\"claude-sonnet-4-20250514\",\"usage\":{\"input_tokens\":80,\"output_tokens\":1}}}\n\n")
		fmt.Fprint(w, "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"streamed\"}}\n\n")
		fmt.Fprint(w, "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":20}}\n\n")
		fmt.Fprint(w, "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n")
	}))
	defer fakeUpstream.Close()

	if err := st.UpsertProfile(ctx, store.ModelProfile{
		ID:         "anthropic-api",
		Name:       "Anthropic Test",
		Track:      store.TrackAPIKey,
		Provider:   "anthropic",
		Protocol:   store.ProtocolAnthropic,
		BaseURL:    fakeUpstream.URL,
		Model:      "claude-sonnet-4-20250514",
		AuthHeader: store.AuthXAPIKey,
		APIKey:     realSecret,
		Enabled:    true,
	}); err != nil {
		t.Fatalf("UpsertProfile: %v", err)
	}

	lease, err := gw.IssueLease(ctx, "anthropic-api", "sess-anth")
	if err != nil {
		t.Fatalf("IssueLease: %v", err)
	}
	if lease.Token == realSecret || len(lease.Token) != 64 {
		t.Fatalf("unexpected lease token: len=%d", len(lease.Token))
	}

	gwSrv := httptest.NewServer(gw.Handler())
	defer gwSrv.Close()

	// 1. Non-streaming Anthropic request
	req, _ := http.NewRequest(http.MethodPost, gwSrv.URL+"/proxy/anthropic-api/v1/messages",
		strings.NewReader(`{"model":"claude-sonnet-4-20250514","max_tokens":64,"messages":[{"role":"user","content":"hi"}]}`))
	req.Header.Set("Authorization", "Bearer "+lease.Token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST /v1/messages: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), "hello from fake anthropic") {
		t.Fatalf("unexpected response %d: %s", resp.StatusCode, body)
	}
	if strings.Contains(string(body), realSecret) {
		t.Fatalf("real secret leaked in response!")
	}

	// 2. Streaming SSE Anthropic request
	req2, _ := http.NewRequest(http.MethodPost, gwSrv.URL+"/proxy/anthropic-api/v1/messages",
		strings.NewReader(`{"model":"claude-sonnet-4-20250514","max_tokens":64,"stream":true,"messages":[{"role":"user","content":"hi"}]}`))
	req2.Header.Set("x-api-key", lease.Token)
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatalf("POST stream: %v", err)
	}
	sseBody, _ := io.ReadAll(resp2.Body)
	resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK || !strings.Contains(string(sseBody), "streamed") {
		t.Fatalf("unexpected SSE %d: %s", resp2.StatusCode, sseBody)
	}

	// Verify real key injected upstream and lease token never leaked upstream.
	mu.Lock()
	for _, h := range seenHeaders {
		if h != realSecret {
			t.Fatalf("upstream saw auth=%q, want realSecret", h)
		}
	}
	mu.Unlock()

	// Verify SQLite usage & cost accounting recorded both calls.
	summary, err := st.GetUsageSummary(ctx)
	if err != nil {
		t.Fatalf("GetUsageSummary: %v", err)
	}
	if summary.TotalRequests != 2 || summary.TotalInputTokens != 200 || summary.TotalOutputToken != 65 || summary.TotalCostUSD <= 0 {
		t.Fatalf("unexpected usage summary: %+v", summary)
	}

	// 3. Lease revocation immediately returns 401.
	lease.Revoke()
	req3, _ := http.NewRequest(http.MethodPost, gwSrv.URL+"/proxy/anthropic-api/v1/messages", strings.NewReader(`{}`))
	req3.Header.Set("Authorization", "Bearer "+lease.Token)
	resp3, err := http.DefaultClient.Do(req3)
	if err != nil {
		t.Fatalf("revoked request: %v", err)
	}
	resp3.Body.Close()
	if resp3.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 after lease revocation, got %d", resp3.StatusCode)
	}
}

func TestAnthropicToOpenAIChatBidirectionalShimJSONAndSSE(t *testing.T) {
	gw, st, _ := newTestGateway(t)
	ctx := context.Background()

	fakeOpenAI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/chat/completions") {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "Bearer sk-qwen-real" {
			http.Error(w, "bad upstream auth", http.StatusUnauthorized)
			return
		}
		var req openAIChatRequest
		_ = json.NewDecoder(r.Body).Decode(&req)

		if !req.Stream {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":    "chatcmpl_1",
				"model": req.Model,
				"choices": []map[string]any{{
					"index": 0,
					"message": map[string]any{
						"role":    "assistant",
						"content": "Checking cluster now.",
						"tool_calls": []map[string]any{{
							"id":   "call_1",
							"type": "function",
							"function": map[string]any{
								"name":      "ops_cluster_health",
								"arguments": `{"namespace":"prod"}`,
							},
						}},
					},
					"finish_reason": "tool_calls",
				}},
				"usage": map[string]int{"prompt_tokens": 50, "completion_tokens": 25, "total_tokens": 75},
			})
			return
		}

		w.Header().Set("Content-Type", "text/event-stream")
		chunks := []string{
			`{"id":"chatcmpl_s","model":"qwen3-coder-plus","choices":[{"index":0,"delta":{"content":"Hello "}}]}`,
			`{"id":"chatcmpl_s","model":"qwen3-coder-plus","choices":[{"index":0,"delta":{"content":"world!"}}]}`,
			`{"id":"chatcmpl_s","model":"qwen3-coder-plus","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_s1","type":"function","function":{"name":"navis_workspace_info","arguments":"{\"a\":"}}]}}]}`,
			`{"id":"chatcmpl_s","model":"qwen3-coder-plus","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1}"}}]},"finish_reason":"tool_calls"}]}`,
			`{"id":"chatcmpl_s","model":"qwen3-coder-plus","choices":[],"usage":{"prompt_tokens":40,"completion_tokens":15}}`,
		}
		for _, c := range chunks {
			fmt.Fprintf(w, "data: %s\n\n", c)
		}
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer fakeOpenAI.Close()

	if err := st.UpsertProfile(ctx, store.ModelProfile{
		ID:         "qwen",
		Name:       "Qwen Test",
		Track:      store.TrackCodingPlan,
		Provider:   "qwen",
		Protocol:   store.ProtocolOpenAIChat,
		BaseURL:    fakeOpenAI.URL + "/v1",
		Model:      "qwen3-coder-plus",
		AuthHeader: store.AuthBearer,
		APIKey:     "sk-qwen-real",
		Enabled:    true,
	}); err != nil {
		t.Fatalf("UpsertProfile: %v", err)
	}

	lease, err := gw.IssueLease(ctx, "qwen", "sess-shim")
	if err != nil {
		t.Fatalf("IssueLease: %v", err)
	}
	gwSrv := httptest.NewServer(gw.Handler())
	defer gwSrv.Close()

	// 1. Non-streaming Anthropic -> OpenAI Chat Completions with tool_use translation
	anthReq := `{
		"model":"claude-sonnet-4",
		"system":"You are Navis",
		"max_tokens":512,
		"tools":[{"name":"ops_cluster_health","description":"check","input_schema":{"type":"object"}}],
		"messages":[{"role":"user","content":"Check prod cluster"}]
	}`
	req, _ := http.NewRequest(http.MethodPost, gwSrv.URL+"/proxy/qwen/v1/messages", strings.NewReader(anthReq))
	req.Header.Set("Authorization", "Bearer "+lease.Token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST shim: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(resp.Body)
		t.Fatalf("shim status %d: %s", resp.StatusCode, b)
	}
	var anthResp struct {
		StopReason string           `json:"stop_reason"`
		Content    []anthropicBlock `json:"content"`
		Usage      struct {
			InputTokens  int64 `json:"input_tokens"`
			OutputTokens int64 `json:"output_tokens"`
		} `json:"usage"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&anthResp); err != nil {
		t.Fatalf("decode translated response: %v", err)
	}
	if anthResp.StopReason != "tool_use" || len(anthResp.Content) != 2 {
		t.Fatalf("unexpected translated anthResp: %+v", anthResp)
	}
	if anthResp.Content[1].Type != "tool_use" || anthResp.Content[1].Name != "ops_cluster_health" {
		t.Fatalf("unexpected tool_use block: %+v", anthResp.Content[1])
	}

	// 2. Streaming SSE Anthropic -> OpenAI Chat Completions
	streamReq := `{"model":"claude-sonnet-4","max_tokens":512,"stream":true,"messages":[{"role":"user","content":"hi"}]}`
	req2, _ := http.NewRequest(http.MethodPost, gwSrv.URL+"/proxy/qwen/v1/messages", strings.NewReader(streamReq))
	req2.Header.Set("Authorization", "Bearer "+lease.Token)
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatalf("POST stream shim: %v", err)
	}
	sseBytes, _ := io.ReadAll(resp2.Body)
	resp2.Body.Close()
	sseText := string(sseBytes)
	for _, want := range []string{
		"event: message_start",
		"\"text_delta\"",
		"Hello ",
		"\"type\":\"tool_use\"",
		"navis_workspace_info",
		"\"input_json_delta\"",
		"event: message_delta",
		"\"stop_reason\":\"tool_use\"",
		"event: message_stop",
	} {
		if !strings.Contains(sseText, want) {
			t.Fatalf("translated SSE missing %q:\n%s", want, sseText)
		}
	}
}

func TestGatewayFallbackChain(t *testing.T) {
	gw, st, _ := newTestGateway(t)
	ctx := context.Background()

	failingUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, `{"error":"overloaded"}`, http.StatusServiceUnavailable)
	}))
	defer failingUpstream.Close()

	healthyUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":          "msg_fb",
			"type":        "message",
			"role":        "assistant",
			"model":       "deepseek-chat",
			"content":     []map[string]any{{"type": "text", "text": "served by fallback"}},
			"stop_reason": "end_turn",
			"usage":       map[string]int{"input_tokens": 10, "output_tokens": 5},
		})
	}))
	defer healthyUpstream.Close()

	_ = st.UpsertProfile(ctx, store.ModelProfile{
		ID:          "primary",
		Name:        "Primary",
		Track:       store.TrackAPIKey,
		Provider:    "anthropic",
		Protocol:    store.ProtocolAnthropic,
		BaseURL:     failingUpstream.URL,
		Model:       "claude-sonnet-4",
		AuthHeader:  store.AuthXAPIKey,
		APIKey:      "sk-primary",
		FallbackIDs: []string{"backup"},
		Enabled:     true,
	})
	_ = st.UpsertProfile(ctx, store.ModelProfile{
		ID:         "backup",
		Name:       "Backup",
		Track:      store.TrackCodingPlan,
		Provider:   "deepseek",
		Protocol:   store.ProtocolAnthropic,
		BaseURL:    healthyUpstream.URL,
		Model:      "deepseek-chat",
		AuthHeader: store.AuthBearer,
		APIKey:     "sk-backup",
		Enabled:    true,
	})

	lease, err := gw.IssueLease(ctx, "primary", "sess-fb")
	if err != nil {
		t.Fatalf("IssueLease: %v", err)
	}
	gwSrv := httptest.NewServer(gw.Handler())
	defer gwSrv.Close()

	req, _ := http.NewRequest(http.MethodPost, gwSrv.URL+"/proxy/primary/v1/messages",
		bytes.NewBufferString(`{"model":"claude-sonnet-4","max_tokens":16,"messages":[{"role":"user","content":"ping"}]}`))
	req.Header.Set("Authorization", "Bearer "+lease.Token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST fallback: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), "served by fallback") {
		t.Fatalf("expected fallback response, got %d: %s", resp.StatusCode, body)
	}
}

func TestOpenAIResponsesPassthroughAndReverseShim(t *testing.T) {
	gw, st, _ := newTestGateway(t)
	ctx := context.Background()

	fakeResponses := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/responses") {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get("Authorization") != "Bearer sk-openai-real" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":     "resp_1",
			"object": "response",
			"model":  "gpt-5-codex",
			"status": "completed",
			"usage":  map[string]int{"input_tokens": 30, "output_tokens": 12},
		})
	}))
	defer fakeResponses.Close()

	fakeAnthropic := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/v1/messages") {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":          "msg_rev",
			"type":        "message",
			"role":        "assistant",
			"model":       "claude-sonnet-4-20250514",
			"content":     []map[string]any{{"type": "text", "text": "translated back to openai"}},
			"stop_reason": "end_turn",
			"usage":       map[string]int{"input_tokens": 22, "output_tokens": 11},
		})
	}))
	defer fakeAnthropic.Close()

	_ = st.UpsertProfile(ctx, store.ModelProfile{
		ID:         "openai-api",
		Name:       "OpenAI Test",
		Track:      store.TrackAPIKey,
		Provider:   "openai",
		Protocol:   store.ProtocolOpenAIResponses,
		BaseURL:    fakeResponses.URL + "/v1",
		Model:      "gpt-5-codex",
		AuthHeader: store.AuthBearer,
		APIKey:     "sk-openai-real",
		Enabled:    true,
	})
	_ = st.UpsertProfile(ctx, store.ModelProfile{
		ID:         "anthropic-api",
		Name:       "Anthropic Reverse Test",
		Track:      store.TrackAPIKey,
		Provider:   "anthropic",
		Protocol:   store.ProtocolAnthropic,
		BaseURL:    fakeAnthropic.URL,
		Model:      "claude-sonnet-4-20250514",
		AuthHeader: store.AuthXAPIKey,
		APIKey:     "sk-ant-real",
		Enabled:    true,
	})

	gwSrv := httptest.NewServer(gw.Handler())
	defer gwSrv.Close()

	// 1. OpenAI /v1/responses passthrough
	leaseOAI, err := gw.IssueLease(ctx, "openai-api", "sess-oai")
	if err != nil {
		t.Fatalf("IssueLease(openai-api): %v", err)
	}
	req1, _ := http.NewRequest(http.MethodPost, gwSrv.URL+"/proxy/openai-api/v1/responses",
		strings.NewReader(`{"model":"gpt-5-codex","input":"hello"}`))
	req1.Header.Set("Authorization", "Bearer "+leaseOAI.Token)
	resp1, err := http.DefaultClient.Do(req1)
	if err != nil {
		t.Fatalf("POST /v1/responses: %v", err)
	}
	b1, _ := io.ReadAll(resp1.Body)
	resp1.Body.Close()
	if resp1.StatusCode != http.StatusOK || !strings.Contains(string(b1), "resp_1") {
		t.Fatalf("unexpected responses passthrough %d: %s", resp1.StatusCode, b1)
	}

	// 2. Reverse shim: OpenAI /v1/chat/completions client -> Anthropic upstream
	leaseAnth, err := gw.IssueLease(ctx, "anthropic-api", "sess-rev")
	if err != nil {
		t.Fatalf("IssueLease(anthropic-api): %v", err)
	}
	req2, _ := http.NewRequest(http.MethodPost, gwSrv.URL+"/proxy/anthropic-api/v1/chat/completions",
		strings.NewReader(`{"model":"claude-sonnet-4-20250514","messages":[{"role":"user","content":"ping"}]}`))
	req2.Header.Set("Authorization", "Bearer "+leaseAnth.Token)
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatalf("POST reverse shim: %v", err)
	}
	b2, _ := io.ReadAll(resp2.Body)
	resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK || !strings.Contains(string(b2), "translated back to openai") || !strings.Contains(string(b2), "chat.completion") {
		t.Fatalf("unexpected reverse shim response %d: %s", resp2.StatusCode, b2)
	}
}

func TestBuildModelsProbeCandidatesAndFetchModels(t *testing.T) {
	cands, err := BuildModelsProbeCandidates("https://api.minimaxi.com/anthropic")
	if err != nil {
		t.Fatalf("BuildModelsProbeCandidates: %v", err)
	}
	wantCands := []string{
		"https://api.minimaxi.com/anthropic/v1/models",
		"https://api.minimaxi.com/anthropic/models",
		"https://api.minimaxi.com/v1/models",
		"https://api.minimaxi.com/models",
	}
	if len(cands) != len(wantCands) {
		t.Fatalf("got %d candidates %v, want %v", len(cands), cands, wantCands)
	}
	for i, w := range wantCands {
		if cands[i] != w {
			t.Fatalf("candidate[%d] = %q, want %q", i, cands[i], w)
		}
	}

	gw, st, _ := newTestGateway(t)
	ctx := context.Background()

	// Mock upstream that returns 404 on /anthropic/v1/models and 200 on stripped /v1/models
	var seenPaths []string
	fakeUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenPaths = append(seenPaths, r.URL.Path)
		if r.URL.Path == "/v1/models" {
			if r.Header.Get("Authorization") != "Bearer sk-minimax-secret" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"data": []map[string]any{
					{"id": "MiniMax-M2.5", "display_name": "MiniMax M2.5", "context_length": 200000},
					{"id": "MiniMax-M2.7", "context_window": 204800},
				},
			})
			return
		}
		http.NotFound(w, r)
	}))
	defer fakeUpstream.Close()

	_ = st.UpsertProfile(ctx, store.ModelProfile{
		ID:         "minimax",
		Name:       "MiniMax",
		Track:      store.TrackCodingPlan,
		Provider:   "minimax",
		Protocol:   store.ProtocolAnthropic,
		BaseURL:    fakeUpstream.URL + "/anthropic",
		Model:      "MiniMax-M2.5",
		AuthHeader: store.AuthBearer,
		APIKey:     "sk-minimax-secret",
		Enabled:    true,
	})

	res, err := gw.FetchProfileModels(ctx, "minimax")
	if err != nil {
		t.Fatalf("FetchProfileModels: %v", err)
	}
	if !res.OK || len(res.Models) != 2 {
		t.Fatalf("unexpected fetch result: %+v (paths=%v)", res, seenPaths)
	}
	if res.Models[0].ID != "MiniMax-M2.5" || res.Models[0].MaxContextSize != 200000 {
		t.Fatalf("unexpected first model: %+v", res.Models[0])
	}
	if res.Models[1].ID != "MiniMax-M2.7" || res.Models[1].MaxContextSize != 204800 {
		t.Fatalf("unexpected second model: %+v", res.Models[1])
	}
	if strings.Contains(res.Message, "sk-minimax-secret") {
		t.Fatalf("secret leaked in message!")
	}
}

func TestTranslatePreservesExplicitModelOverride(t *testing.T) {
	// 1. Explicit non-claude model on a non-anthropic profile must be preserved (subagent / model switcher).
	raw := []byte(`{"model":"qwen3-coder-next","max_tokens":128,"messages":[{"role":"user","content":"hi"}]}`)
	_, _, model, err := translateAnthropicToOpenAIChatReq(raw, "qwen3-coder-plus", "qwen")
	if err != nil {
		t.Fatalf("translate: %v", err)
	}
	if model != "qwen3-coder-next" {
		t.Fatalf("expected explicit model qwen3-coder-next to be preserved, got %q", model)
	}

	// 2. Default Claude CLI alias sent to a Chinese OpenAI-compat profile still maps to defaultModel.
	rawClaude := []byte(`{"model":"claude-sonnet-4-5","max_tokens":128,"messages":[{"role":"user","content":"hi"}]}`)
	_, _, mapped, err := translateAnthropicToOpenAIChatReq(rawClaude, "qwen3-coder-plus", "qwen")
	if err != nil {
		t.Fatalf("translate claude alias: %v", err)
	}
	if mapped != "qwen3-coder-plus" {
		t.Fatalf("expected claude alias mapped to qwen3-coder-plus, got %q", mapped)
	}
}

func TestParseModelsListResponseExtendedContextFields(t *testing.T) {
	payload := []byte(`{
		"data": [
			{"id": "DeepSeek-Flash", "max_model_len": 1000000},
			{"id": "MiniMax-M4", "limits": {"context": "1M"}},
			{"id": "MiniMax-M3.1-Flash", "capabilities": {"limits": {"max_context_window_tokens": 256000}}},
			{"id": "openrouter-custom", "top_provider": {"context_length": "400K"}, "max_input_tokens": 128000}
		]
	}`)

	models := ParseModelsListResponse(payload)
	if len(models) != 4 {
		t.Fatalf("got %d models, want 4", len(models))
	}
	if models[0].ID != "DeepSeek-Flash" || models[0].MaxContextSize != 1000000 {
		t.Fatalf("DeepSeek-Flash ctx = %+v, want 1000000", models[0])
	}
	if models[1].ID != "MiniMax-M4" || models[1].MaxContextSize != 1000000 {
		t.Fatalf("MiniMax-M4 ctx = %+v, want 1000000", models[1])
	}
	if models[2].ID != "MiniMax-M3.1-Flash" || models[2].MaxContextSize != 256000 {
		t.Fatalf("MiniMax-M3.1-Flash ctx = %+v, want 256000", models[2])
	}
	if models[3].ID != "openrouter-custom" || models[3].MaxContextSize != 128000 {
		// top-level max_input_tokens takes precedence over nested top_provider
		t.Fatalf("openrouter-custom ctx = %+v, want 128000", models[3])
	}
}

func TestTranslateAnthropicServerToolsAndEmptySchemas(t *testing.T) {
	// 1. Anthropic server-side built-in tool (web_search_20250305 without input_schema)
	// must be omitted when translating to OpenAI Chat Completions (e.g., MiniMax).
	serverOnlyReq := []byte(`{
		"model":"claude-sonnet-4-5",
		"max_tokens":512,
		"tools":[{"type":"web_search_20250305","name":"web_search","max_uses":8}],
		"messages":[{"role":"user","content":"what is kubernetes"}]
	}`)
	oaiBytes, _, _, err := translateAnthropicToOpenAIChatReq(serverOnlyReq, "MiniMax-M4", "minimax")
	if err != nil {
		t.Fatalf("translateAnthropicToOpenAIChatReq: %v", err)
	}
	var oaiOut openAIChatRequest
	if err := json.Unmarshal(oaiBytes, &oaiOut); err != nil {
		t.Fatalf("decode oaiOut: %v", err)
	}
	if len(oaiOut.Tools) != 0 {
		t.Fatalf("expected web_search_20250305 to be stripped, got %d tools: %+v", len(oaiOut.Tools), oaiOut.Tools)
	}

	// 2. Custom tool with missing or empty {} input_schema must be normalized to {"type":"object","properties":{}}.
	emptySchemaReq := []byte(`{
		"model":"claude-sonnet-4-5",
		"max_tokens":512,
		"tools":[
			{"type":"web_search_20250305","name":"web_search"},
			{"name":"navis_workspace_info","description":"inspect workspace","input_schema":{}},
			{"name":"ops_cluster_health","description":"health check"}
		],
		"messages":[{"role":"user","content":"check"}]
	}`)
	oaiBytes2, _, _, err := translateAnthropicToOpenAIChatReq(emptySchemaReq, "MiniMax-M4", "minimax")
	if err != nil {
		t.Fatalf("translate emptySchemaReq: %v", err)
	}
	var oaiOut2 openAIChatRequest
	if err := json.Unmarshal(oaiBytes2, &oaiOut2); err != nil {
		t.Fatalf("decode oaiOut2: %v", err)
	}
	if len(oaiOut2.Tools) != 2 {
		t.Fatalf("expected 2 custom tools after stripping web_search_20250305, got %d", len(oaiOut2.Tools))
	}
	for _, tl := range oaiOut2.Tools {
		var schema map[string]any
		if err := json.Unmarshal(tl.Function.Parameters, &schema); err != nil {
			t.Fatalf("invalid normalized schema for %s: %v", tl.Function.Name, err)
		}
		if schema["type"] != "object" {
			t.Fatalf("expected type=object for %s, got %v", tl.Function.Name, schema)
		}
		if _, hasProps := schema["properties"]; !hasProps {
			t.Fatalf("expected properties map for %s, got %v", tl.Function.Name, schema)
		}
	}

	// 3. Mode 3 Anthropic passthrough: non-anthropic provider strips web_search_20250305 and matching tool_choice.
	gw, st, _ := newTestGateway(t)
	ctx := context.Background()

	var seenCompatTools, seenAnthropicTools []map[string]any
	var seenCompatToolChoice bool
	fakeUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		rawTools, _ := body["tools"].([]any)
		var list []map[string]any
		for _, item := range rawTools {
			if m, ok := item.(map[string]any); ok {
				list = append(list, m)
			}
		}
		if r.Header.Get("Authorization") == "Bearer sk-mm-anth" {
			seenCompatTools = list
			_, seenCompatToolChoice = body["tool_choice"]
		} else {
			seenAnthropicTools = list
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"id":"msg_1","type":"message","role":"assistant","model":"m","content":[{"type":"text","text":"ok"}],"stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":1}}`))
	}))
	defer fakeUpstream.Close()

	_ = st.UpsertProfile(ctx, store.ModelProfile{
		ID:         "minimax-anth",
		Name:       "MiniMax Anth",
		Track:      store.TrackCodingPlan,
		Provider:   "minimax",
		Protocol:   store.ProtocolAnthropic,
		BaseURL:    fakeUpstream.URL,
		Model:      "MiniMax-M4",
		AuthHeader: store.AuthBearer,
		APIKey:     "sk-mm-anth",
		Enabled:    true,
	})
	_ = st.UpsertProfile(ctx, store.ModelProfile{
		ID:         "anthropic-api",
		Name:       "Anthropic Official",
		Track:      store.TrackAPIKey,
		Provider:   "anthropic",
		Protocol:   store.ProtocolAnthropic,
		BaseURL:    fakeUpstream.URL,
		Model:      "claude-sonnet-4-5",
		AuthHeader: store.AuthXAPIKey,
		APIKey:     "sk-ant-real",
		Enabled:    true,
	})

	gwSrv := httptest.NewServer(gw.Handler())
	defer gwSrv.Close()

	payload := `{"model":"claude-sonnet-4-5","max_tokens":128,"tool_choice":{"type":"tool","name":"web_search"},"tools":[{"type":"web_search_20250305","name":"web_search"}],"messages":[{"role":"user","content":"hi"}]}`

	leaseCompat, _ := gw.IssueLease(ctx, "minimax-anth", "s1")
	req1, _ := http.NewRequest(http.MethodPost, gwSrv.URL+"/proxy/minimax-anth/v1/messages", strings.NewReader(payload))
	req1.Header.Set("Authorization", "Bearer "+leaseCompat.Token)
	resp1, err := http.DefaultClient.Do(req1)
	if err != nil {
		t.Fatalf("compat POST: %v", err)
	}
	resp1.Body.Close()
	if len(seenCompatTools) != 0 || seenCompatToolChoice {
		t.Fatalf("expected compatible upstream to strip server tool and tool_choice, got tools=%+v tool_choice=%v", seenCompatTools, seenCompatToolChoice)
	}

	leaseAnth, _ := gw.IssueLease(ctx, "anthropic-api", "s2")
	req2, _ := http.NewRequest(http.MethodPost, gwSrv.URL+"/proxy/anthropic-api/v1/messages", strings.NewReader(payload))
	req2.Header.Set("Authorization", "Bearer "+leaseAnth.Token)
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatalf("anthropic POST: %v", err)
	}
	resp2.Body.Close()
	if len(seenAnthropicTools) != 1 {
		t.Fatalf("expected real anthropic provider to preserve web_search_20250305, got %+v", seenAnthropicTools)
	}
}

func TestOpenAIChatReasoningToAnthropicThinkingJSONAndSSE(t *testing.T) {
	gw, st, _ := newTestGateway(t)
	ctx := context.Background()

	var seenHistoryReqBody string
	fakeOpenAI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		bodyBytes, _ := io.ReadAll(r.Body)
		seenHistoryReqBody = string(bodyBytes)
		var req struct {
			Stream bool   `json:"stream"`
			Model  string `json:"model"`
			Messages []struct {
				Content string `json:"content"`
			} `json:"messages"`
		}
		_ = json.Unmarshal(bodyBytes, &req)

		mode := ""
		if len(req.Messages) > 0 {
			mode = req.Messages[len(req.Messages)-1].Content
		}

		if !req.Stream {
			w.Header().Set("Content-Type", "application/json")
			if mode == "json-think-tag" {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"id":    "chatcmpl_tag",
					"model": req.Model,
					"choices": []map[string]any{{
						"index": 0,
						"message": map[string]any{
							"role":    "assistant",
							"content": "<think>Inspecting kubeconfig</think>\n\nCluster is healthy.",
						},
						"finish_reason": "stop",
					}},
					"usage": map[string]int{"prompt_tokens": 10, "completion_tokens": 20},
				})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id":    "chatcmpl_rc",
				"model": req.Model,
				"choices": []map[string]any{{
					"index": 0,
					"message": map[string]any{
						"role":              "assistant",
						"reasoning_content": "Step 1: check pods.",
						"content":           "All pods running.",
					},
					"finish_reason": "stop",
				}},
				"usage": map[string]int{"prompt_tokens": 10, "completion_tokens": 20},
			})
			return
		}

		w.Header().Set("Content-Type", "text/event-stream")
		var chunks []string
		switch mode {
		case "sse-reasoning-content":
			chunks = []string{
				`{"id":"c1","model":"MiniMax-M4","choices":[{"index":0,"delta":{"reasoning_content":"Checking "}}]}`,
				`{"id":"c1","model":"MiniMax-M4","choices":[{"index":0,"delta":{"reasoning_content":"k6 nodes."}}]}`,
				`{"id":"c1","model":"MiniMax-M4","choices":[{"index":0,"delta":{"content":"Done."}}]}`,
				`{"id":"c1","model":"MiniMax-M4","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"Bash","arguments":"{\"command\":\"kubectl\"}"}}]},"finish_reason":"tool_calls"}]}`,
			}
		case "sse-reasoning-details":
			chunks = []string{
				`{"id":"c2","model":"MiniMax-M4","choices":[{"index":0,"delta":{"reasoning_details":[{"type":"reasoning.text","text":"MiniMax reasoning step"}]}}]}`,
				`{"id":"c2","model":"MiniMax-M4","choices":[{"index":0,"delta":{"content":"Answer."},"finish_reason":"stop"}]}`,
			}
		case "sse-think-tag":
			chunks = []string{
				`{"id":"c3","model":"MiniMax-M4","choices":[{"index":0,"delta":{"content":"<th"}}]}`,
				`{"id":"c3","model":"MiniMax-M4","choices":[{"index":0,"delta":{"content":"ink>思考"}}]}`,
				`{"id":"c3","model":"MiniMax-M4","choices":[{"index":0,"delta":{"content":"中</thi"}}]}`,
				`{"id":"c3","model":"MiniMax-M4","choices":[{"index":0,"delta":{"content":"nk>\n\n正文内容"}}]}`,
				`{"id":"c3","model":"MiniMax-M4","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}`,
			}
		}
		for _, c := range chunks {
			fmt.Fprintf(w, "data: %s\n\n", c)
		}
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer fakeOpenAI.Close()

	if err := st.UpsertProfile(ctx, store.ModelProfile{
		ID:         "minimax-oai",
		Name:       "MiniMax OAI",
		Track:      store.TrackCodingPlan,
		Provider:   "minimax",
		Protocol:   store.ProtocolOpenAIChat,
		BaseURL:    fakeOpenAI.URL + "/v1",
		Model:      "MiniMax-M4",
		AuthHeader: store.AuthBearer,
		APIKey:     "sk-mm-oai",
		Enabled:    true,
	}); err != nil {
		t.Fatalf("UpsertProfile: %v", err)
	}
	lease, err := gw.IssueLease(ctx, "minimax-oai", "sess-think")
	if err != nil {
		t.Fatalf("IssueLease: %v", err)
	}
	gwSrv := httptest.NewServer(gw.Handler())
	defer gwSrv.Close()

	postAnth := func(body string) []byte {
		req, _ := http.NewRequest(http.MethodPost, gwSrv.URL+"/proxy/minimax-oai/v1/messages", strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+lease.Token)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("POST proxy: %v", err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("status %d: %s", resp.StatusCode, b)
		}
		return b
	}

	// 1. Non-stream reasoning_content + history thinking block ignored cleanly
	rawRC := postAnth(`{
		"model":"MiniMax-M4",
		"max_tokens":512,
		"messages":[
			{"role":"assistant","content":[{"type":"thinking","thinking":"prior secret thought"},{"type":"text","text":"prior reply"}]},
			{"role":"user","content":"json-rc"}
		]
	}`)
	if strings.Contains(seenHistoryReqBody, "prior secret thought") {
		t.Fatalf("expected prior thinking block to be ignored in OpenAI request, got: %s", seenHistoryReqBody)
	}
	var respRC struct {
		Content []anthropicBlock `json:"content"`
	}
	if err := json.Unmarshal(rawRC, &respRC); err != nil {
		t.Fatalf("decode respRC: %v", err)
	}
	if len(respRC.Content) != 2 || respRC.Content[0].Type != "thinking" || respRC.Content[0].Thinking != "Step 1: check pods." || respRC.Content[1].Type != "text" || respRC.Content[1].Text != "All pods running." {
		t.Fatalf("unexpected non-stream reasoning_content blocks: %+v", respRC.Content)
	}

	// 2. Non-stream <think> tag split
	rawTag := postAnth(`{"model":"MiniMax-M4","max_tokens":512,"messages":[{"role":"user","content":"json-think-tag"}]}`)
	var respTag struct {
		Content []anthropicBlock `json:"content"`
	}
	if err := json.Unmarshal(rawTag, &respTag); err != nil {
		t.Fatalf("decode respTag: %v", err)
	}
	if len(respTag.Content) != 2 || respTag.Content[0].Type != "thinking" || respTag.Content[0].Thinking != "Inspecting kubeconfig" || respTag.Content[1].Type != "text" || respTag.Content[1].Text != "Cluster is healthy." {
		t.Fatalf("unexpected non-stream <think> blocks: %+v", respTag.Content)
	}

	// 3. SSE reasoning_content -> thinking_delta -> block stop -> text_delta -> tool_use
	sseRC := string(postAnth(`{"model":"MiniMax-M4","max_tokens":512,"stream":true,"messages":[{"role":"user","content":"sse-reasoning-content"}]}`))
	thinkIdx := strings.Index(sseRC, `"type":"thinking_delta"`)
	stopIdx := strings.Index(sseRC, `"index":0,"type":"content_block_stop"`)
	textIdx := strings.Index(sseRC, `"type":"text_delta"`)
	toolIdx := strings.Index(sseRC, `"type":"tool_use"`)
	if thinkIdx < 0 || stopIdx < 0 || textIdx < 0 || toolIdx < 0 || !(thinkIdx < stopIdx && stopIdx < textIdx && textIdx < toolIdx) {
		t.Fatalf("unexpected SSE reasoning_content order:\n%s", sseRC)
	}
	if !strings.Contains(sseRC, `"thinking":"Checking "`) || !strings.Contains(sseRC, `"thinking":"k6 nodes."`) {
		t.Fatalf("missing thinking delta text:\n%s", sseRC)
	}

	// 4. SSE reasoning_details (MiniMax format)
	sseDetails := string(postAnth(`{"model":"MiniMax-M4","max_tokens":512,"stream":true,"messages":[{"role":"user","content":"sse-reasoning-details"}]}`))
	if !strings.Contains(sseDetails, `"type":"thinking_delta"`) || !strings.Contains(sseDetails, `MiniMax reasoning step`) || !strings.Contains(sseDetails, `Answer.`) {
		t.Fatalf("unexpected SSE reasoning_details:\n%s", sseDetails)
	}

	// 5. SSE split <think>...</think> across chunks
	sseTag := string(postAnth(`{"model":"MiniMax-M4","max_tokens":512,"stream":true,"messages":[{"role":"user","content":"sse-think-tag"}]}`))
	if strings.Contains(sseTag, "<think>") || strings.Contains(sseTag, "</think>") {
		t.Fatalf("SSE output leaked <think> tags:\n%s", sseTag)
	}
	if !strings.Contains(sseTag, `"thinking":"思考"`) || !strings.Contains(sseTag, `"thinking":"中"`) || !strings.Contains(sseTag, `"text":"正文内容"`) {
		t.Fatalf("unexpected SSE split <think> output:\n%s", sseTag)
	}
}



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
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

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

func TestDefaultPresetsDualTrackGoogleAndLegacySubscriptionGuard(t *testing.T) {
	gw, st, _ := newTestGateway(t)
	ctx := context.Background()

	profiles, err := st.ListProfiles(ctx)
	if err != nil {
		t.Fatalf("ListProfiles: %v", err)
	}

	byID := map[string]store.ModelProfile{}
	for _, p := range profiles {
		byID[p.ID] = p
	}
	for _, retired := range []string{"claude-subscription", "chatgpt-codex-subscription"} {
		if _, exists := byID[retired]; exists {
			t.Fatalf("retired Track 1 subscription preset %q must not be seeded", retired)
		}
	}
	for _, want := range []string{
		"anthropic-api", "openai-api", "google-gemini", "deepseek", "kimi",
		"zhipu-glm", "qwen", "minimax", "openrouter", "ollama-local", "external-gateway",
	} {
		if _, ok := byID[want]; !ok {
			t.Errorf("missing expected preset %q", want)
		}
	}

	gem := byID["google-gemini"]
	if gem.Protocol != store.ProtocolGoogle || gem.AuthHeader != store.AuthXGoogAPIKey || gem.BaseURL != "https://generativelanguage.googleapis.com/v1beta" {
		t.Fatalf("unexpected google-gemini preset: %+v", gem)
	}

	// Verify Gemini pricing branches.
	proCost := EstimateCostUSD("google", "gemini-2.5-pro", 1_000_000, 1_000_000, 1_000_000)
	flashCost := EstimateCostUSD("google", "gemini-2.5-flash", 1_000_000, 1_000_000, 1_000_000)
	if proCost <= flashCost || flashCost <= 0 {
		t.Fatalf("unexpected gemini pricing: pro=%f flash=%f", proCost, flashCost)
	}
	if ollamaCost := EstimateCostUSD("ollama", "qwen2.5-coder:32b", 10000, 5000, 0); ollamaCost != 0 {
		t.Fatalf("expected 0 cost for ollama, got %f", ollamaCost)
	}

	// Even if a legacy Track 1 subscription row is present and enabled in an old DB,
	// IssueLease must reject it and TestProfile must report deprecated/not OK.
	_ = st.UpsertProfile(ctx, store.ModelProfile{
		ID:         "legacy-sub",
		Name:       "Legacy Sub",
		Track:      store.TrackSubscription,
		Provider:   "anthropic",
		Protocol:   store.ProtocolNativeCLI,
		AuthHeader: store.AuthNone,
		Enabled:    true,
	})
	if _, err := gw.IssueLease(ctx, "legacy-sub", "sess-1"); !errors.Is(err, ErrSubscriptionNativeOnly) {
		t.Fatalf("IssueLease(legacy-sub) = %v, want ErrSubscriptionNativeOnly", err)
	}
	tr, err := gw.TestProfile(ctx, "legacy-sub")
	if err != nil || tr.OK {
		t.Fatalf("TestProfile(legacy-sub) = (%+v, %v), want OK=false", tr, err)
	}
}

func TestGatewayHTTPClientStreamingTimeouts(t *testing.T) {
	gw, _, _ := newTestGateway(t)
	if gw.client.Timeout != 0 {
		t.Fatalf("expected client.Timeout == 0 for long streaming SSE, got %v", gw.client.Timeout)
	}
	tr, ok := gw.client.Transport.(*http.Transport)
	if !ok || tr == nil {
		t.Fatalf("expected *http.Transport on gateway client, got %T", gw.client.Transport)
	}
	if tr.ResponseHeaderTimeout != 2*time.Minute {
		t.Fatalf("expected ResponseHeaderTimeout == 2m, got %v", tr.ResponseHeaderTimeout)
	}
}

func TestJoinUpstreamPathGeneralization(t *testing.T) {
	cases := []struct {
		name     string
		baseURL  string
		restPath string
		rawQuery string
		protocol string
		want     string
	}{
		{
			name:     "anthropic base without v1 + /messages auto-adds /v1",
			baseURL:  "https://api.anthropic.com",
			restPath: "/messages",
			protocol: store.ProtocolAnthropic,
			want:     "https://api.anthropic.com/v1/messages",
		},
		{
			name:     "anthropic base without v1 + /v1/messages preserves /v1",
			baseURL:  "https://api.anthropic.com",
			restPath: "/v1/messages",
			protocol: store.ProtocolAnthropic,
			want:     "https://api.anthropic.com/v1/messages",
		},
		{
			name:     "anthropic base with /v1 + /v1/messages deduplicates /v1",
			baseURL:  "https://api.anthropic.com/v1",
			restPath: "/v1/messages",
			protocol: store.ProtocolAnthropic,
			want:     "https://api.anthropic.com/v1/messages",
		},
		{
			name:     "deepseek anthropic base + /messages auto-adds /v1",
			baseURL:  "https://api.deepseek.com/anthropic",
			restPath: "/messages",
			protocol: store.ProtocolAnthropic,
			want:     "https://api.deepseek.com/anthropic/v1/messages",
		},
		{
			name:     "deepseek anthropic base + /v1/messages",
			baseURL:  "https://api.deepseek.com/anthropic",
			restPath: "/v1/messages",
			protocol: store.ProtocolAnthropic,
			want:     "https://api.deepseek.com/anthropic/v1/messages",
		},
		{
			name:     "openai responses base with /v1 + /responses",
			baseURL:  "https://api.openai.com/v1",
			restPath: "/responses",
			protocol: store.ProtocolOpenAIResponses,
			want:     "https://api.openai.com/v1/responses",
		},
		{
			name:     "openai responses base without /v1 + /responses auto-adds /v1",
			baseURL:  "https://api.openai.com",
			restPath: "/responses",
			protocol: store.ProtocolOpenAIResponses,
			want:     "https://api.openai.com/v1/responses",
		},
		{
			name:     "openai responses base with /v1 + /v1/responses deduplicates",
			baseURL:  "https://api.openai.com/v1",
			restPath: "/v1/responses",
			protocol: store.ProtocolOpenAIResponses,
			want:     "https://api.openai.com/v1/responses",
		},
		{
			name:     "zhipu /v4 + /chat/completions MUST NOT add /v1",
			baseURL:  "https://open.bigmodel.cn/api/paas/v4",
			restPath: "/chat/completions",
			protocol: store.ProtocolOpenAIChat,
			want:     "https://open.bigmodel.cn/api/paas/v4/chat/completions",
		},
		{
			name:     "zhipu /v4 + /v1/chat/completions strips /v1 and keeps /v4",
			baseURL:  "https://open.bigmodel.cn/api/paas/v4",
			restPath: "/v1/chat/completions",
			protocol: store.ProtocolOpenAIChat,
			want:     "https://open.bigmodel.cn/api/paas/v4/chat/completions",
		},
		{
			name:     "zhipu /v4 + /v4/chat/completions deduplicates /v4",
			baseURL:  "https://open.bigmodel.cn/api/paas/v4",
			restPath: "/v4/chat/completions",
			protocol: store.ProtocolOpenAIChat,
			want:     "https://open.bigmodel.cn/api/paas/v4/chat/completions",
		},
		{
			name:     "google /v1beta + /v1beta/models deduplicates and strips key query",
			baseURL:  "https://generativelanguage.googleapis.com/v1beta",
			restPath: "/v1beta/models/gemini-2.5-pro:streamGenerateContent",
			rawQuery: "alt=sse&key=lease-secret-token",
			protocol: store.ProtocolGoogle,
			want:     "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse",
		},
		{
			name:     "google base without version + /models auto-adds /v1beta",
			baseURL:  "https://generativelanguage.googleapis.com",
			restPath: "/models/gemini-2.5-pro:streamGenerateContent",
			rawQuery: "alt=sse",
			protocol: store.ProtocolGoogle,
			want:     "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse",
		},
		{
			name:     "google /v1alpha + /v1alpha/models deduplicates",
			baseURL:  "https://generativelanguage.googleapis.com/v1alpha",
			restPath: "/v1alpha/models/gemini-2.5-pro:generateContent",
			protocol: store.ProtocolGoogle,
			want:     "https://generativelanguage.googleapis.com/v1alpha/models/gemini-2.5-pro:generateContent",
		},
		{
			name:     "non-version vllm prefix still auto-adds /v1",
			baseURL:  "http://127.0.0.1:8000/vllm",
			restPath: "/chat/completions",
			protocol: store.ProtocolOpenAIChat,
			want:     "http://127.0.0.1:8000/vllm/v1/chat/completions",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			u, err := url.Parse(tc.baseURL)
			if err != nil {
				t.Fatalf("url.Parse: %v", err)
			}
			got := joinUpstreamPath(u, tc.restPath, tc.rawQuery, tc.protocol)
			if got != tc.want {
				t.Fatalf("joinUpstreamPath(%q, %q, %q, %q) = %q, want %q",
					tc.baseURL, tc.restPath, tc.rawQuery, tc.protocol, got, tc.want)
			}
		})
	}
}

func TestAnthropicPassthroughSSECacheUsageAndLeaseRevocation(t *testing.T) {
	gw, st, bus := newTestGateway(t)
	ctx := context.Background()
	evCh, unsub := bus.Subscribe(16)
	defer unsub()

	const realSecret = "sk-ant-real-secret-key-999"
	var mu sync.Mutex
	var seenHeaders []string
	var seenPaths []string

	fakeUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seenHeaders = append(seenHeaders, r.Header.Get("x-api-key"))
		seenPaths = append(seenPaths, r.URL.Path)
		mu.Unlock()

		if r.Header.Get("Authorization") != "" {
			t.Errorf("upstream should not receive leaked Authorization header: %q", r.Header.Get("Authorization"))
		}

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
				"usage": map[string]int{
					"input_tokens":                120,
					"output_tokens":               45,
					"cache_creation_input_tokens": 30,
					"cache_read_input_tokens":     200,
				},
			})
			return
		}
		w.Header().Set("Content-Type", "text/event-stream")
		fmt.Fprint(w, "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_s\",\"model\":\"claude-sonnet-4-20250514\",\"usage\":{\"input_tokens\":80,\"cache_creation_input_tokens\":40,\"cache_read_input_tokens\":100,\"output_tokens\":1}}}\n\n")
		fmt.Fprint(w, "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"streamed\"}}\n\n")
		// message_delta repeats cache_creation_input_tokens (must not double-count) and updates cache_read_input_tokens & output_tokens
		fmt.Fprint(w, "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":20,\"cache_creation_input_tokens\":40,\"cache_read_input_tokens\":150}}\n\n")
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

	// 1. Non-streaming Anthropic request without /v1 prefix (verifies auto-/v1)
	req, _ := http.NewRequest(http.MethodPost, gwSrv.URL+"/proxy/anthropic-api/messages",
		strings.NewReader(`{"model":"claude-sonnet-4-20250514","max_tokens":64,"messages":[{"role":"user","content":"hi"}]}`))
	req.Header.Set("Authorization", "Bearer "+lease.Token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST /messages: %v", err)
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

	mu.Lock()
	for i, h := range seenHeaders {
		if h != realSecret {
			t.Fatalf("req[%d] upstream saw x-api-key=%q, want realSecret", i, h)
		}
		if seenPaths[i] != "/v1/messages" {
			t.Fatalf("req[%d] upstream path=%q, want /v1/messages", i, seenPaths[i])
		}
	}
	mu.Unlock()

	// Verify both usage events recorded cache_read_tokens and folded cache_creation_input_tokens without double-counting.
	// Req 1: input=120+30=150, output=45, cacheRead=200
	// Req 2: input=80+40=120, output=20, cacheRead=150
	var recorded []store.TokenUsage
	for len(recorded) < 2 {
		select {
		case ev := <-evCh:
			if ev.Type == eventbus.EventUsageRecorded {
				if rec, ok := ev.Payload.(store.TokenUsage); ok {
					recorded = append(recorded, rec)
				}
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("timed out waiting for usage events, got %d", len(recorded))
		}
	}
	if recorded[0].InputTokens != 150 || recorded[0].OutputTokens != 45 || recorded[0].CacheReadTokens != 200 {
		t.Fatalf("unexpected req1 usage: %+v", recorded[0])
	}
	if recorded[1].InputTokens != 120 || recorded[1].OutputTokens != 20 || recorded[1].CacheReadTokens != 150 {
		t.Fatalf("unexpected req2 usage: %+v", recorded[1])
	}

	summary, err := st.GetUsageSummary(ctx)
	if err != nil {
		t.Fatalf("GetUsageSummary: %v", err)
	}
	if summary.TotalRequests != 2 || summary.TotalInputTokens != 270 || summary.TotalOutputToken != 65 || summary.TotalCostUSD <= 0 {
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

func TestOpenAIResponsesAndChatNativePassthroughSSEAndCachedTokens(t *testing.T) {
	gw, st, bus := newTestGateway(t)
	ctx := context.Background()
	evCh, unsub := bus.Subscribe(16)
	defer unsub()

	fakeOpenAI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/responses":
			if r.Header.Get("Authorization") != "Bearer sk-openai-real" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			var req struct {
				Stream bool `json:"stream"`
			}
			_ = json.NewDecoder(r.Body).Decode(&req)
			if !req.Stream {
				w.Header().Set("Content-Type", "application/json")
				_ = json.NewEncoder(w).Encode(map[string]any{
					"id":     "resp_1",
					"object": "response",
					"model":  "gpt-5.4",
					"status": "completed",
					"usage": map[string]any{
						"input_tokens":         500,
						"output_tokens":        120,
						"input_tokens_details": map[string]int{"cached_tokens": 350},
					},
				})
				return
			}
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, "event: response.created\ndata: {\"type\":\"response.created\",\"response\":{\"id\":\"resp_s\",\"model\":\"gpt-5.4\"}}\n\n")
			fmt.Fprint(w, "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"hello responses\"}\n\n")
			fmt.Fprint(w, "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_s\",\"model\":\"gpt-5.4\",\"usage\":{\"input_tokens\":600,\"output_tokens\":90,\"input_tokens_details\":{\"cached_tokens\":400}}}}\n\n")

		case "/api/paas/v4/chat/completions":
			if r.Header.Get("Authorization") != "Bearer sk-zhipu-real" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "text/event-stream")
			chunks := []string{
				`{"id":"chatcmpl_1","model":"glm-4.7","choices":[{"index":0,"delta":{"reasoning_content":"Thinking step..."}}],"usage":null}`,
				`{"id":"chatcmpl_1","model":"glm-4.7","choices":[{"index":0,"delta":{"content":"Final answer."}}],"usage":null}`,
				`{"id":"chatcmpl_1","model":"glm-4.7","choices":[],"usage":{"prompt_tokens":320,"completion_tokens":75,"prompt_tokens_details":{"cached_tokens":180}}}`,
			}
			for _, c := range chunks {
				fmt.Fprintf(w, "data: %s\n\n", c)
			}
			fmt.Fprint(w, "data: [DONE]\n\n")

		default:
			http.Error(w, "unexpected path: "+r.URL.Path, http.StatusNotFound)
		}
	}))
	defer fakeOpenAI.Close()

	_ = st.UpsertProfile(ctx, store.ModelProfile{
		ID:         "openai-api",
		Name:       "OpenAI Responses Test",
		Track:      store.TrackAPIKey,
		Provider:   "openai",
		Protocol:   store.ProtocolOpenAIResponses,
		BaseURL:    fakeOpenAI.URL + "/v1",
		Model:      "gpt-5.4",
		AuthHeader: store.AuthBearer,
		APIKey:     "sk-openai-real",
		Enabled:    true,
	})
	_ = st.UpsertProfile(ctx, store.ModelProfile{
		ID:         "zhipu-oai",
		Name:       "Zhipu OpenAI Chat v4",
		Track:      store.TrackCodingPlan,
		Provider:   "zhipu",
		Protocol:   store.ProtocolOpenAIChat,
		BaseURL:    fakeOpenAI.URL + "/api/paas/v4",
		Model:      "glm-4.7",
		AuthHeader: store.AuthBearer,
		APIKey:     "sk-zhipu-real",
		Enabled:    true,
	})

	gwSrv := httptest.NewServer(gw.Handler())
	defer gwSrv.Close()

	// 1. OpenAI Responses JSON + SSE passthrough
	leaseOAI, err := gw.IssueLease(ctx, "openai-api", "sess-oai")
	if err != nil {
		t.Fatalf("IssueLease(openai-api): %v", err)
	}
	reqJSON, _ := http.NewRequest(http.MethodPost, gwSrv.URL+"/proxy/openai-api/responses",
		strings.NewReader(`{"model":"gpt-5.4","input":"hello"}`))
	reqJSON.Header.Set("Authorization", "Bearer "+leaseOAI.Token)
	respJSON, err := http.DefaultClient.Do(reqJSON)
	if err != nil {
		t.Fatalf("POST /responses JSON: %v", err)
	}
	bJSON, _ := io.ReadAll(respJSON.Body)
	respJSON.Body.Close()
	if respJSON.StatusCode != http.StatusOK || !strings.Contains(string(bJSON), "resp_1") {
		t.Fatalf("unexpected responses JSON %d: %s", respJSON.StatusCode, bJSON)
	}

	reqSSE, _ := http.NewRequest(http.MethodPost, gwSrv.URL+"/proxy/openai-api/responses",
		strings.NewReader(`{"model":"gpt-5.4","input":"hello","stream":true}`))
	reqSSE.Header.Set("Authorization", "Bearer "+leaseOAI.Token)
	respSSE, err := http.DefaultClient.Do(reqSSE)
	if err != nil {
		t.Fatalf("POST /responses SSE: %v", err)
	}
	bSSE, _ := io.ReadAll(respSSE.Body)
	respSSE.Body.Close()
	if respSSE.StatusCode != http.StatusOK || !strings.Contains(string(bSSE), "hello responses") {
		t.Fatalf("unexpected responses SSE %d: %s", respSSE.StatusCode, bSSE)
	}

	// 2. OpenAI Chat Completions native SSE passthrough on Zhipu /v4 (preserves reasoning_content verbatim)
	leaseZhipu, err := gw.IssueLease(ctx, "zhipu-oai", "sess-zhipu")
	if err != nil {
		t.Fatalf("IssueLease(zhipu-oai): %v", err)
	}
	reqChat, _ := http.NewRequest(http.MethodPost, gwSrv.URL+"/proxy/zhipu-oai/chat/completions",
		strings.NewReader(`{"model":"glm-4.7","stream":true,"stream_options":{"include_usage":true},"messages":[{"role":"user","content":"hi"}]}`))
	reqChat.Header.Set("Authorization", "Bearer "+leaseZhipu.Token)
	respChat, err := http.DefaultClient.Do(reqChat)
	if err != nil {
		t.Fatalf("POST /chat/completions: %v", err)
	}
	bChat, _ := io.ReadAll(respChat.Body)
	respChat.Body.Close()
	if respChat.StatusCode != http.StatusOK || !strings.Contains(string(bChat), "reasoning_content") || !strings.Contains(string(bChat), "Final answer.") {
		t.Fatalf("unexpected chat SSE passthrough %d: %s", respChat.StatusCode, bChat)
	}

	var recorded []store.TokenUsage
	for len(recorded) < 3 {
		select {
		case ev := <-evCh:
			if ev.Type == eventbus.EventUsageRecorded {
				if rec, ok := ev.Payload.(store.TokenUsage); ok {
					recorded = append(recorded, rec)
				}
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("timed out waiting for 3 usage events, got %d", len(recorded))
		}
	}
	if recorded[0].InputTokens != 500 || recorded[0].OutputTokens != 120 || recorded[0].CacheReadTokens != 350 {
		t.Fatalf("unexpected Responses JSON usage: %+v", recorded[0])
	}
	if recorded[1].InputTokens != 600 || recorded[1].OutputTokens != 90 || recorded[1].CacheReadTokens != 400 {
		t.Fatalf("unexpected Responses SSE usage: %+v", recorded[1])
	}
	if recorded[2].Model != "glm-4.7" || recorded[2].InputTokens != 320 || recorded[2].OutputTokens != 75 || recorded[2].CacheReadTokens != 180 {
		t.Fatalf("unexpected OpenAI Chat SSE usage: %+v", recorded[2])
	}
}

func TestGoogleGeminiPassthroughAuthStrippingSSEAndThinkingUsage(t *testing.T) {
	gw, st, bus := newTestGateway(t)
	ctx := context.Background()
	evCh, unsub := bus.Subscribe(16)
	defer unsub()

	const realGoogleKey = "AIzaSyRealGoogleSecretKey999"
	var mu sync.Mutex
	type seenReq struct {
		path      string
		rawQuery  string
		googKey   string
		auth      string
		xAPIKey   string
	}
	var seen []seenReq

	fakeGoogle := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seen = append(seen, seenReq{
			path:     r.URL.Path,
			rawQuery: r.URL.RawQuery,
			googKey:  r.Header.Get("x-goog-api-key"),
			auth:     r.Header.Get("Authorization"),
			xAPIKey:  r.Header.Get("x-api-key"),
		})
		mu.Unlock()

		if r.Header.Get("x-goog-api-key") != realGoogleKey {
			http.Error(w, "bad google api key", http.StatusUnauthorized)
			return
		}
		if strings.Contains(r.URL.Path, ":streamGenerateContent") {
			w.Header().Set("Content-Type", "text/event-stream")
			fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"thought\":true,\"text\":\"reasoning...\"}]}}],\"modelVersion\":\"gemini-2.5-pro\",\"usageMetadata\":{\"promptTokenCount\":400,\"candidatesTokenCount\":5,\"thoughtsTokenCount\":80}}\n\n")
			fmt.Fprint(w, "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Hello from Gemini!\"}]}}],\"modelVersion\":\"gemini-2.5-pro\",\"usageMetadata\":{\"promptTokenCount\":400,\"candidatesTokenCount\":60,\"thoughtsTokenCount\":140,\"cachedContentTokenCount\":150}}\n\n")
			return
		}
		// Non-streaming generateContent omitting modelVersion to verify URL fallback model extraction
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"candidates": []map[string]any{{
				"content": map[string]any{"parts": []map[string]any{{"text": "flash reply"}}},
			}},
			"usageMetadata": map[string]int{
				"promptTokenCount":        220,
				"candidatesTokenCount":    30,
				"thoughtsTokenCount":      50,
				"cachedContentTokenCount": 90,
			},
		})
	}))
	defer fakeGoogle.Close()

	if err := st.UpsertProfile(ctx, store.ModelProfile{
		ID:         "google-gemini",
		Name:       "Google Gemini Test",
		Track:      store.TrackAPIKey,
		Provider:   "google",
		Protocol:   store.ProtocolGoogle,
		BaseURL:    fakeGoogle.URL + "/v1beta",
		Model:      "gemini-2.5-pro",
		AuthHeader: store.AuthXGoogAPIKey,
		APIKey:     realGoogleKey,
		Enabled:    true,
	}); err != nil {
		t.Fatalf("UpsertProfile: %v", err)
	}

	lease, err := gw.IssueLease(ctx, "google-gemini", "sess-gem")
	if err != nil {
		t.Fatalf("IssueLease(google-gemini): %v", err)
	}

	gwSrv := httptest.NewServer(gw.Handler())
	defer gwSrv.Close()

	// 1. Streaming Gemini request authenticated with x-goog-api-key lease header + /v1beta dedup
	req1, _ := http.NewRequest(http.MethodPost,
		gwSrv.URL+"/proxy/google-gemini/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse",
		strings.NewReader(`{"contents":[{"role":"user","parts":[{"text":"hi"}]}]}`))
	req1.Header.Set("x-goog-api-key", lease.Token)
	resp1, err := http.DefaultClient.Do(req1)
	if err != nil {
		t.Fatalf("POST gemini stream: %v", err)
	}
	b1, _ := io.ReadAll(resp1.Body)
	resp1.Body.Close()
	if resp1.StatusCode != http.StatusOK || !strings.Contains(string(b1), "Hello from Gemini!") {
		t.Fatalf("unexpected gemini SSE %d: %s", resp1.StatusCode, b1)
	}
	if strings.Contains(string(b1), realGoogleKey) {
		t.Fatalf("real Google API key leaked into response!")
	}

	// 2. Non-streaming Gemini request authenticated with ?key=<leaseToken> query fallback (must be stripped upstream)
	req2, _ := http.NewRequest(http.MethodPost,
		gwSrv.URL+"/proxy/google-gemini/v1beta/models/gemini-2.5-flash:generateContent?key="+lease.Token+"&foo=bar",
		strings.NewReader(`{"contents":[{"role":"user","parts":[{"text":"hi"}]}]}`))
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatalf("POST gemini json: %v", err)
	}
	b2, _ := io.ReadAll(resp2.Body)
	resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK || !strings.Contains(string(b2), "flash reply") {
		t.Fatalf("unexpected gemini JSON %d: %s", resp2.StatusCode, b2)
	}

	mu.Lock()
	if len(seen) != 2 {
		t.Fatalf("expected 2 upstream requests, got %d", len(seen))
	}
	if seen[0].path != "/v1beta/models/gemini-2.5-pro:streamGenerateContent" || seen[0].rawQuery != "alt=sse" {
		t.Fatalf("unexpected gemini req1 upstream path/query: %+v", seen[0])
	}
	if seen[1].path != "/v1beta/models/gemini-2.5-flash:generateContent" || seen[1].rawQuery != "foo=bar" {
		t.Fatalf("expected ?key= stripped and foo=bar preserved, got: %+v", seen[1])
	}
	for i, s := range seen {
		if s.googKey != realGoogleKey || s.auth != "" || s.xAPIKey != "" || strings.Contains(s.rawQuery, lease.Token) {
			t.Fatalf("req[%d] leaked lease or wrong auth headers: %+v", i, s)
		}
	}
	mu.Unlock()

	// Verify SQLite usage & thinking token aggregation (OutputTokens = candidates + thoughts)
	var recorded []store.TokenUsage
	for len(recorded) < 2 {
		select {
		case ev := <-evCh:
			if ev.Type == eventbus.EventUsageRecorded {
				if rec, ok := ev.Payload.(store.TokenUsage); ok {
					recorded = append(recorded, rec)
				}
			}
		case <-time.After(2 * time.Second):
			t.Fatalf("timed out waiting for gemini usage events, got %d", len(recorded))
		}
	}
	if recorded[0].Model != "gemini-2.5-pro" || recorded[0].InputTokens != 400 || recorded[0].OutputTokens != 200 || recorded[0].CacheReadTokens != 150 || recorded[0].EstimatedCostUSD <= 0 {
		t.Fatalf("unexpected gemini SSE usage: %+v", recorded[0])
	}
	if recorded[1].Model != "gemini-2.5-flash" || recorded[1].InputTokens != 220 || recorded[1].OutputTokens != 80 || recorded[1].CacheReadTokens != 90 || recorded[1].EstimatedCostUSD <= 0 {
		t.Fatalf("unexpected gemini JSON usage (model should fallback from URL): %+v", recorded[1])
	}
}

func TestGatewaySameProtocolFallbackChain(t *testing.T) {
	gw, st, _ := newTestGateway(t)
	ctx := context.Background()

	var crossProtocolHits int
	crossProtocolUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		crossProtocolHits++
		http.Error(w, `{"error":"wrong protocol"}`, http.StatusBadRequest)
	}))
	defer crossProtocolUpstream.Close()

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
			"content":     []map[string]any{{"type": "text", "text": "served by same-protocol fallback"}},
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
		FallbackIDs: []string{"cross-protocol-openai", "backup-anth"},
		Enabled:     true,
	})
	_ = st.UpsertProfile(ctx, store.ModelProfile{
		ID:         "cross-protocol-openai",
		Name:       "Cross Protocol OpenAI",
		Track:      store.TrackAPIKey,
		Provider:   "openai",
		Protocol:   store.ProtocolOpenAIResponses,
		BaseURL:    crossProtocolUpstream.URL + "/v1",
		Model:      "gpt-5.4",
		AuthHeader: store.AuthBearer,
		APIKey:     "sk-cross",
		Enabled:    true,
	})
	_ = st.UpsertProfile(ctx, store.ModelProfile{
		ID:         "backup-anth",
		Name:       "Backup Anthropic",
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
	if resp.StatusCode != http.StatusOK || !strings.Contains(string(body), "served by same-protocol fallback") {
		t.Fatalf("expected same-protocol fallback response, got %d: %s", resp.StatusCode, body)
	}
	if crossProtocolHits != 0 {
		t.Fatalf("cross-protocol fallback profile must never be called, got %d hits", crossProtocolHits)
	}
}

func TestCompatibleAnthropicToolSchemaSanitization(t *testing.T) {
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
		Model:      "MiniMax-M2.5",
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

	// 1. Server tool stripped & empty custom tool schema normalized for compatible upstream
	payload := `{"model":"claude-sonnet-4-5","max_tokens":128,"tool_choice":{"type":"tool","name":"web_search"},"tools":[{"type":"web_search_20250305","name":"web_search"},{"name":"navis_workspace_info","description":"inspect","input_schema":{}}],"messages":[{"role":"user","content":"hi"}]}`

	leaseCompat, _ := gw.IssueLease(ctx, "minimax-anth", "s1")
	req1, _ := http.NewRequest(http.MethodPost, gwSrv.URL+"/proxy/minimax-anth/v1/messages", strings.NewReader(payload))
	req1.Header.Set("Authorization", "Bearer "+leaseCompat.Token)
	resp1, err := http.DefaultClient.Do(req1)
	if err != nil {
		t.Fatalf("compat POST: %v", err)
	}
	resp1.Body.Close()
	if len(seenCompatTools) != 1 || seenCompatToolChoice {
		t.Fatalf("expected compatible upstream to keep 1 normalized custom tool and drop server tool_choice, got tools=%+v tool_choice=%v", seenCompatTools, seenCompatToolChoice)
	}
	schema, _ := seenCompatTools[0]["input_schema"].(map[string]any)
	if schema["type"] != "object" {
		t.Fatalf("expected normalized schema type=object, got %+v", schema)
	}
	if _, hasProps := schema["properties"]; !hasProps {
		t.Fatalf("expected normalized schema properties={}, got %+v", schema)
	}

	// 2. Official Anthropic upstream preserves all tools verbatim
	leaseAnth, _ := gw.IssueLease(ctx, "anthropic-api", "s2")
	req2, _ := http.NewRequest(http.MethodPost, gwSrv.URL+"/proxy/anthropic-api/v1/messages", strings.NewReader(payload))
	req2.Header.Set("Authorization", "Bearer "+leaseAnth.Token)
	resp2, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatalf("anthropic POST: %v", err)
	}
	resp2.Body.Close()
	if len(seenAnthropicTools) != 2 {
		t.Fatalf("expected official anthropic provider to preserve both tools, got %+v", seenAnthropicTools)
	}
}

func TestBuildModelsProbeCandidatesFetchModelsAndTestProfile(t *testing.T) {
	// 1. MiniMax suffix-stripping probe candidates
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

	// 2. Google Gemini /v1beta & bare host & Zhipu /v4 candidates
	gemCands, err := buildModelsProbeCandidatesForProtocol("https://generativelanguage.googleapis.com/v1beta", store.ProtocolGoogle)
	if err != nil || len(gemCands) != 1 || gemCands[0] != "https://generativelanguage.googleapis.com/v1beta/models" {
		t.Fatalf("unexpected google /v1beta candidates: %v err=%v", gemCands, err)
	}
	gemBareCands, err := buildModelsProbeCandidatesForProtocol("https://generativelanguage.googleapis.com", store.ProtocolGoogle)
	if err != nil || len(gemBareCands) < 1 || gemBareCands[0] != "https://generativelanguage.googleapis.com/v1beta/models" {
		t.Fatalf("unexpected google bare candidates: %v err=%v", gemBareCands, err)
	}
	zhipuCands, err := BuildModelsProbeCandidates("https://open.bigmodel.cn/api/paas/v4")
	if err != nil || len(zhipuCands) != 1 || zhipuCands[0] != "https://open.bigmodel.cn/api/paas/v4/models" {
		t.Fatalf("unexpected zhipu /v4 candidates: %v err=%v", zhipuCands, err)
	}

	gw, st, _ := newTestGateway(t)
	ctx := context.Background()

	// 3. Mock MiniMax fallback /v1/models + Mock Google /v1beta/models
	var seenPaths []string
	fakeUpstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenPaths = append(seenPaths, r.URL.Path)
		switch r.URL.Path {
		case "/v1/models":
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
		case "/v1beta/models":
			if r.Header.Get("x-goog-api-key") != "AIzaSy-test-key" {
				http.Error(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"models": []map[string]any{
					{"name": "models/gemini-2.5-pro", "displayName": "Gemini 2.5 Pro", "inputTokenLimit": 1048576},
					{"name": "models/gemini-2.5-flash", "displayName": "Gemini 2.5 Flash", "inputTokenLimit": 1048576},
				},
			})
		default:
			http.NotFound(w, r)
		}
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
	_ = st.UpsertProfile(ctx, store.ModelProfile{
		ID:         "google-gemini",
		Name:       "Google Gemini",
		Track:      store.TrackAPIKey,
		Provider:   "google",
		Protocol:   store.ProtocolGoogle,
		BaseURL:    fakeUpstream.URL, // intentionally omit /v1beta to test auto-/v1beta in both FetchProfileModels & TestProfile
		Model:      "gemini-2.5-pro",
		AuthHeader: store.AuthXGoogAPIKey,
		APIKey:     "AIzaSy-test-key",
		Enabled:    true,
	})

	res, err := gw.FetchProfileModels(ctx, "minimax")
	if err != nil {
		t.Fatalf("FetchProfileModels(minimax): %v", err)
	}
	if !res.OK || len(res.Models) != 2 || res.Models[0].MaxContextSize != 200000 || res.Models[1].MaxContextSize != 204800 {
		t.Fatalf("unexpected minimax fetch result: %+v (paths=%v)", res, seenPaths)
	}
	if strings.Contains(res.Message, "sk-minimax-secret") {
		t.Fatalf("secret leaked in message!")
	}

	gemRes, err := gw.FetchProfileModels(ctx, "google-gemini")
	if err != nil {
		t.Fatalf("FetchProfileModels(google-gemini): %v", err)
	}
	if !gemRes.OK || len(gemRes.Models) != 2 {
		t.Fatalf("unexpected google fetch result: %+v", gemRes)
	}
	if gemRes.Models[0].ID != "gemini-2.5-pro" || gemRes.Models[0].DisplayName != "Gemini 2.5 Pro" || gemRes.Models[0].MaxContextSize != 1048576 {
		t.Fatalf("unexpected first google model: %+v", gemRes.Models[0])
	}

	testRes, err := gw.TestProfile(ctx, "google-gemini")
	if err != nil || !testRes.OK || testRes.Status != http.StatusOK {
		t.Fatalf("TestProfile(google-gemini) failed: res=%+v err=%v", testRes, err)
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
		t.Fatalf("openrouter-custom ctx = %+v, want 128000", models[3])
	}
}

func TestSSEUsagePreFilterAndDeepSeekCacheHit(t *testing.T) {
	// Text delta chunks after model is known must be skipped without JSON unmarshaling.
	if shouldInspectSSEUsage(`{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello"}}`, true) {
		t.Fatal("expected Anthropic text_delta to be skipped by SSE pre-filter")
	}
	if shouldInspectSSEUsage(`{"type":"response.output_text.delta","delta":"hello"}`, true) {
		t.Fatal("expected OpenAI Responses text delta to be skipped by SSE pre-filter")
	}
	if shouldInspectSSEUsage(`{"id":"c1","model":"deepseek-chat","choices":[{"delta":{"content":"hi"}}],"usage":null}`, true) {
		t.Fatal("expected OpenAI Chat chunk with usage:null after modelSeen to be skipped by SSE pre-filter")
	}
	// First OpenAI Chat chunk (modelSeen == false) MUST be inspected to capture model name.
	if !shouldInspectSSEUsage(`{"id":"c1","model":"deepseek-chat","choices":[{"delta":{"content":"hi"}}],"usage":null}`, false) {
		t.Fatal("expected first OpenAI Chat chunk to be inspected for model name")
	}
	// Usage lines MUST always be inspected across all 4 protocols.
	for _, payload := range []string{
		`{"type":"message_delta","usage":{"output_tokens":12,"cache_read_input_tokens":50}}`,
		`{"type":"response.completed","response":{"usage":{"input_tokens":10,"output_tokens":5,"input_tokens_details":{"cached_tokens":4}}}}`,
		`{"id":"c1","choices":[],"usage":{"prompt_tokens":100,"completion_tokens":20,"prompt_cache_hit_tokens":60}}`,
		`{"candidates":[],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":5,"thoughtsTokenCount":8,"cachedContentTokenCount":3}}`,
	} {
		if !shouldInspectSSEUsage(payload, true) {
			t.Fatalf("expected SSE pre-filter to inspect usage payload: %s", payload)
		}
	}

	// Verify DeepSeek prompt_cache_hit_tokens extraction in JSON & SSE.
	u := extractUsageFromJSON([]byte(`{"model":"deepseek-reasoner","usage":{"prompt_tokens":200,"completion_tokens":80,"prompt_cache_hit_tokens":120}}`), "fallback")
	if u.Model != "deepseek-reasoner" || u.InputTokens != 200 || u.OutputTokens != 80 || u.CacheReadTokens != 120 {
		t.Fatalf("unexpected DeepSeek JSON usage: %+v", u)
	}
}

package llmproxy

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestRejectsUnauthorizedAndRevokedLeases(t *testing.T) {
	gw := New(Profile{
		ID:         "deepseek",
		Name:       "DeepSeek",
		BaseURL:    "http://127.0.0.1:1/anthropic",
		Model:      "deepseek-chat",
		AuthHeader: AuthBearer,
		APIKey:     "sk-secret",
	})
	lease, err := gw.IssueLease("deepseek")
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(gw.Handler())
	defer ts.Close()

	call := func(path, bearer string) int {
		req, _ := http.NewRequest(http.MethodPost, ts.URL+path, strings.NewReader(`{}`))
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}

	if code := call("/proxy/deepseek/v1/messages", ""); code != http.StatusUnauthorized {
		t.Fatalf("missing token = %d, want 401", code)
	}
	if code := call("/proxy/deepseek/v1/messages", "wrong-token"); code != http.StatusUnauthorized {
		t.Fatalf("wrong token = %d, want 401", code)
	}
	if code := call("/proxy/kimi/v1/messages", lease.Token); code != http.StatusUnauthorized {
		t.Fatalf("wrong profileId = %d, want 401", code)
	}

	lease.Revoke()
	if code := call("/proxy/deepseek/v1/messages", lease.Token); code != http.StatusUnauthorized {
		t.Fatalf("revoked token = %d, want 401", code)
	}
}

func TestProxiesSSEAndSwapsSecrets(t *testing.T) {
	var gotPath, gotQuery, gotAuth, gotXAPIKey string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotQuery = r.URL.RawQuery
		gotAuth = r.Header.Get("Authorization")
		gotXAPIKey = r.Header.Get("x-api-key")
		w.Header().Set("Content-Type", "text/event-stream")
		w.Write([]byte("event: ping\ndata: {}\n\n"))
	}))
	defer upstream.Close()

	gw := New(Profile{
		ID:         "deepseek",
		Name:       "DeepSeek",
		BaseURL:    upstream.URL + "/anthropic",
		Model:      "deepseek-chat",
		AuthHeader: AuthBearer,
		APIKey:     "sk-real-upstream-secret",
	})
	lease, err := gw.IssueLease("deepseek")
	if err != nil {
		t.Fatal(err)
	}
	defer lease.Revoke()

	proxySrv := httptest.NewServer(gw.Handler())
	defer proxySrv.Close()

	req, _ := http.NewRequest(http.MethodPost, proxySrv.URL+"/proxy/deepseek/v1/messages?beta=true", strings.NewReader(`{"stream":true}`))
	req.Header.Set("Authorization", "Bearer "+lease.Token)
	req.Header.Set("x-api-key", lease.Token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	if gotPath != "/anthropic/v1/messages" || gotQuery != "beta=true" {
		t.Fatalf("upstream path/query = %q %q", gotPath, gotQuery)
	}
	if gotAuth != "Bearer sk-real-upstream-secret" || gotXAPIKey != "" {
		t.Fatalf("upstream headers auth=%q x-api-key=%q (lease token leaked or real key missing)", gotAuth, gotXAPIKey)
	}
	if !strings.Contains(string(body), "event: ping") {
		t.Fatalf("body = %q", body)
	}

	// Safe summary never exposes API keys.
	summaries, _ := json.Marshal(gw.ListProfiles())
	if strings.Contains(string(summaries), "sk-real-upstream-secret") {
		t.Fatalf("ListProfiles leaked API key: %s", summaries)
	}
}

func TestClaudeEnvNeverContainsRealKey(t *testing.T) {
	gw := New(DefaultPresets()...)
	gw.Configure("kimi", "", "sk-kimi-secret", "")
	lease, err := gw.IssueLease("kimi")
	if err != nil {
		t.Fatal(err)
	}
	defer lease.Revoke()

	env := strings.Join(ClaudeEnv("127.0.0.1:50000", lease), "\n")
	if strings.Contains(env, "sk-kimi-secret") {
		t.Fatalf("ClaudeEnv leaked API key: %s", env)
	}
	if !strings.Contains(env, "ANTHROPIC_BASE_URL=http://127.0.0.1:50000/proxy/kimi") {
		t.Fatalf("unexpected ANTHROPIC_BASE_URL: %s", env)
	}
	if !strings.Contains(env, "ANTHROPIC_MODEL=kimi-k2-thinking") {
		t.Fatalf("missing ANTHROPIC_MODEL: %s", env)
	}
}

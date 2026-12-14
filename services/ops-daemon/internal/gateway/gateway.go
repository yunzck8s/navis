package gateway

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

var (
	ErrProfileNotFound        = errors.New("gateway: model profile not found")
	ErrProfileDisabled        = errors.New("gateway: model profile is disabled")
	ErrProfileNoKey           = errors.New("gateway: model profile has no API key configured")
	ErrSubscriptionNativeOnly = errors.New("gateway: subscription profile uses native CLI login directly (no proxy lease or OAuth scraping)")
)

// Lease is an ephemeral 256-bit credential scoped to one session and profile.
type Lease struct {
	Token     string    `json:"token"`
	ProfileID string    `json:"profileId"`
	SessionID string    `json:"sessionId,omitempty"`
	Model     string    `json:"model,omitempty"`
	ProxyPath string    `json:"proxyPath"`
	IssuedAt  time.Time `json:"issuedAt"`
	Revoke    func()    `json:"-"`
}

type leaseEntry struct {
	token     string
	profileID string
	sessionID string
	issuedAt  time.Time
}

// TestResult describes the outcome of probing a model profile.
type TestResult struct {
	OK        bool   `json:"ok"`
	Track     string `json:"track"`
	Protocol  string `json:"protocol"`
	Status    int    `json:"status,omitempty"`
	LatencyMs int64  `json:"latencyMs"`
	Message   string `json:"message"`
}

// Gateway routes /proxy/<profileID>/... requests with ephemeral Lease Tokens,
// multi-protocol translation, fallback chains, and SQLite usage accounting.
type Gateway struct {
	store  *store.Store
	bus    *eventbus.Bus
	client *http.Client

	mu     sync.RWMutex
	leases map[string]leaseEntry
}

// New initializes the Gateway and seeds built-in Three-Track presets into st.
func New(ctx context.Context, st *store.Store, bus *eventbus.Bus) (*Gateway, error) {
	for _, p := range DefaultProfiles() {
		if err := st.SeedProfile(ctx, p); err != nil {
			return nil, fmt.Errorf("gateway: seed preset %s: %w", p.ID, err)
		}
	}
	return &Gateway{
		store:  st,
		bus:    bus,
		client: &http.Client{Timeout: 5 * time.Minute},
		leases: make(map[string]leaseEntry),
	}, nil
}

// IssueLease mints a cryptographically random 256-bit Lease Token bound to profileID.
// Track 1 subscription profiles are rejected with ErrSubscriptionNativeOnly because
// official CLIs (`claude`, `codex`) authenticate natively without token scraping.
func (g *Gateway) IssueLease(ctx context.Context, profileID, sessionID string) (Lease, error) {
	p, err := g.store.GetProfile(ctx, profileID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return Lease{}, fmt.Errorf("%w: %s", ErrProfileNotFound, profileID)
		}
		return Lease{}, err
	}
	if !p.Enabled {
		return Lease{}, fmt.Errorf("%w: %s", ErrProfileDisabled, profileID)
	}
	if p.Track == store.TrackSubscription || p.Protocol == store.ProtocolNativeCLI {
		return Lease{}, fmt.Errorf("%w: %s", ErrSubscriptionNativeOnly, profileID)
	}
	if p.AuthHeader != store.AuthNone && p.APIKey == "" {
		return Lease{}, fmt.Errorf("%w: %s", ErrProfileNoKey, p.Name)
	}
	if _, err := parseUpstreamURL(p.BaseURL); err != nil {
		return Lease{}, fmt.Errorf("gateway: invalid baseUrl for %s: %w", profileID, err)
	}

	var buf [32]byte
	if _, err := rand.Read(buf[:]); err != nil {
		return Lease{}, err
	}
	tok := hex.EncodeToString(buf[:])
	now := time.Now().UTC()

	g.mu.Lock()
	g.leases[tok] = leaseEntry{
		token:     tok,
		profileID: profileID,
		sessionID: sessionID,
		issuedAt:  now,
	}
	g.mu.Unlock()

	var once sync.Once
	revoke := func() {
		once.Do(func() {
			g.RevokeLease(tok)
		})
	}

	return Lease{
		Token:     tok,
		ProfileID: profileID,
		SessionID: sessionID,
		Model:     p.Model,
		ProxyPath: "/proxy/" + profileID,
		IssuedAt:  now,
		Revoke:    revoke,
	}, nil
}

// RevokeLease immediately invalidates an active lease token.
func (g *Gateway) RevokeLease(token string) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	_, ok := g.leases[token]
	delete(g.leases, token)
	return ok
}

// TestProfile checks profile configuration and upstream reachability safely.
func (g *Gateway) TestProfile(ctx context.Context, profileID string) (TestResult, error) {
	start := time.Now()
	p, err := g.store.GetProfile(ctx, profileID)
	if err != nil {
		return TestResult{}, err
	}
	if p.Track == store.TrackSubscription || p.Protocol == store.ProtocolNativeCLI {
		return TestResult{
			OK:        true,
			Track:     p.Track,
			Protocol:  p.Protocol,
			LatencyMs: time.Since(start).Milliseconds(),
			Message:   "Native CLI subscription profile (handled directly by official CLI; no API key required)",
		}, nil
	}
	if p.AuthHeader != store.AuthNone && p.APIKey == "" {
		return TestResult{
			OK:        false,
			Track:     p.Track,
			Protocol:  p.Protocol,
			LatencyMs: time.Since(start).Milliseconds(),
			Message:   "API key is not configured",
		}, nil
	}
	u, err := parseUpstreamURL(p.BaseURL)
	if err != nil {
		return TestResult{
			OK:        false,
			Track:     p.Track,
			Protocol:  p.Protocol,
			LatencyMs: time.Since(start).Milliseconds(),
			Message:   err.Error(),
		}, nil
	}

	probeURL := strings.TrimRight(u.String(), "/") + "/models"
	if p.Protocol == store.ProtocolAnthropic && !strings.HasSuffix(u.Path, "/v1") {
		probeURL = strings.TrimRight(u.String(), "/") + "/v1/models"
	}
	reqCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, probeURL, nil)
	if err != nil {
		return TestResult{OK: false, Track: p.Track, Protocol: p.Protocol, Message: err.Error()}, nil
	}
	applyUpstreamAuth(req, p)
	if p.Protocol == store.ProtocolAnthropic {
		req.Header.Set("anthropic-version", "2023-06-01")
	}

	resp, err := g.client.Do(req)
	lat := time.Since(start).Milliseconds()
	if err != nil {
		return TestResult{OK: false, Track: p.Track, Protocol: p.Protocol, LatencyMs: lat, Message: err.Error()}, nil
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))

	ok := resp.StatusCode >= 200 && resp.StatusCode < 300
	msg := fmt.Sprintf("HTTP %d from %s", resp.StatusCode, u.Host)
	if !ok && resp.StatusCode == http.StatusNotFound {
		// Some compatible gateways do not implement /models; treat non-auth 404 as reachable.
		ok = true
		msg = fmt.Sprintf("Endpoint reachable (%s returned 404 on /models probe)", u.Host)
	}
	return TestResult{
		OK:        ok,
		Track:     p.Track,
		Protocol:  p.Protocol,
		Status:    resp.StatusCode,
		LatencyMs: lat,
		Message:   msg,
	}, nil
}

// Handler returns the HTTP handler serving /proxy/<profileId>/...
func (g *Gateway) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		profileID, restPath, ok := splitProxyPath(r.URL.Path)
		if !ok {
			http.NotFound(w, r)
			return
		}
		tok := extractLeaseToken(r)
		if tok == "" {
			http.Error(w, "unauthorized: missing lease token", http.StatusUnauthorized)
			return
		}
		primary, sessionID, ok := g.authorize(r.Context(), profileID, tok)
		if !ok {
			http.Error(w, "unauthorized: invalid or revoked lease token", http.StatusUnauthorized)
			return
		}

		var bodyBytes []byte
		if r.Body != nil {
			var err error
			bodyBytes, err = io.ReadAll(io.LimitReader(r.Body, 32<<20))
			if err != nil {
				http.Error(w, "failed to read request body", http.StatusBadRequest)
				return
			}
		}

		candidates := g.resolveCandidates(r.Context(), primary)
		var lastStatus int
		var lastBody []byte
		var lastErr error

		for idx, prof := range candidates {
			start := time.Now()
			status, usage, retryable, errResp, err := g.dispatchOnce(r.Context(), w, r, prof, restPath, bodyBytes, idx < len(candidates)-1)
			if err == nil && !retryable {
				g.recordUsage(sessionID, prof, usage, time.Since(start), status)
				return
			}
			lastStatus = status
			lastBody = errResp
			lastErr = err
			if !retryable {
				g.recordUsage(sessionID, prof, usage, time.Since(start), status)
				return
			}
		}

		if lastStatus > 0 && len(lastBody) > 0 {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(lastStatus)
			_, _ = w.Write(lastBody)
			return
		}
		if lastErr != nil {
			http.Error(w, "upstream gateway error", http.StatusBadGateway)
			return
		}
		http.Error(w, "all upstream providers failed", http.StatusBadGateway)
	})
}

func (g *Gateway) resolveCandidates(ctx context.Context, primary store.ModelProfile) []store.ModelProfile {
	seen := map[string]bool{primary.ID: true}
	out := []store.ModelProfile{primary}
	for _, fbID := range primary.FallbackIDs {
		if seen[fbID] {
			continue
		}
		fb, err := g.store.GetProfile(ctx, fbID)
		if err != nil || !fb.Enabled {
			continue
		}
		if fb.Track == store.TrackSubscription || fb.Protocol == store.ProtocolNativeCLI {
			continue
		}
		if fb.AuthHeader != store.AuthNone && fb.APIKey == "" {
			continue
		}
		seen[fbID] = true
		out = append(out, fb)
	}
	return out
}

// dispatchOnce executes a single upstream attempt, performing bidirectional
// protocol translation when the client endpoint differs from the profile protocol.
func (g *Gateway) dispatchOnce(
	ctx context.Context,
	w http.ResponseWriter,
	origReq *http.Request,
	prof store.ModelProfile,
	restPath string,
	bodyBytes []byte,
	canFallback bool,
) (status int, usage usageMetrics, retryable bool, errBody []byte, err error) {
	baseURL, err := parseUpstreamURL(prof.BaseURL)
	if err != nil {
		return http.StatusBadGateway, usageMetrics{}, canFallback, nil, err
	}

	isAnthropicClient := strings.HasSuffix(restPath, "/v1/messages") || restPath == "/messages"
	isOpenAIChatClient := strings.HasSuffix(restPath, "/chat/completions")

	// Mode 1: Anthropic client -> OpenAI Chat Completions upstream (bidirectional shim)
	if origReq.Method == http.MethodPost && isAnthropicClient && prof.Protocol == store.ProtocolOpenAIChat {
		return g.dispatchAnthropicToOpenAIChat(ctx, w, baseURL, prof, bodyBytes, canFallback)
	}

	// Mode 2: OpenAI Chat Completions client -> Anthropic upstream (reverse shim)
	if origReq.Method == http.MethodPost && isOpenAIChatClient && prof.Protocol == store.ProtocolAnthropic {
		return g.dispatchOpenAIChatToAnthropic(ctx, w, baseURL, prof, bodyBytes, canFallback)
	}

	// Mode 3: Native passthrough (Anthropic -> Anthropic, OpenAI Responses -> Responses, OpenAI Chat -> Chat)
	if origReq.Method == http.MethodPost && isAnthropicClient && prof.Protocol == store.ProtocolAnthropic && strings.ToLower(prof.Provider) != "anthropic" {
		bodyBytes = sanitizeAnthropicRequestForCompatibleUpstream(bodyBytes)
	}
	targetURL := joinUpstreamPath(baseURL, restPath, origReq.URL.RawQuery)
	outReq, err := http.NewRequestWithContext(ctx, origReq.Method, targetURL, bytes.NewReader(bodyBytes))
	if err != nil {
		return http.StatusInternalServerError, usageMetrics{}, false, nil, err
	}
	copySafeHeaders(outReq.Header, origReq.Header)
	applyUpstreamAuth(outReq, prof)
	if prof.Protocol == store.ProtocolAnthropic && outReq.Header.Get("anthropic-version") == "" {
		outReq.Header.Set("anthropic-version", "2023-06-01")
	}

	resp, err := g.client.Do(outReq)
	if err != nil {
		return http.StatusBadGateway, usageMetrics{}, canFallback, nil, err
	}
	defer resp.Body.Close()

	if shouldFallbackStatus(resp.StatusCode) && canFallback {
		errBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
		log.Printf("[gateway] upstream fallback: profile=%s protocol=%s %s %s -> %d", prof.ID, prof.Protocol, origReq.Method, redactURLForLog(targetURL), resp.StatusCode)
		return resp.StatusCode, usageMetrics{}, true, errBytes, fmt.Errorf("upstream status %d", resp.StatusCode)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		log.Printf("[gateway] upstream error: profile=%s protocol=%s %s %s -> %d", prof.ID, prof.Protocol, origReq.Method, redactURLForLog(targetURL), resp.StatusCode)
	}

	// Copy response headers (excluding hop-by-hop headers).
	for k, vals := range resp.Header {
		if strings.EqualFold(k, "Content-Length") || strings.EqualFold(k, "Transfer-Encoding") {
			continue
		}
		for _, v := range vals {
			w.Header().Add(k, v)
		}
	}

	if strings.Contains(strings.ToLower(resp.Header.Get("Content-Type")), "text/event-stream") {
		w.WriteHeader(resp.StatusCode)
		u := streamPassthroughSSE(w, resp.Body, prof.Model)
		return resp.StatusCode, u, false, nil, nil
	}

	respBytes, err := io.ReadAll(resp.Body)
	if err != nil {
		return http.StatusBadGateway, usageMetrics{}, false, nil, err
	}
	u := extractUsageFromJSON(respBytes, prof.Model)
	w.WriteHeader(resp.StatusCode)
	_, _ = w.Write(respBytes)
	return resp.StatusCode, u, false, nil, nil
}

func (g *Gateway) dispatchAnthropicToOpenAIChat(
	ctx context.Context,
	w http.ResponseWriter,
	baseURL *url.URL,
	prof store.ModelProfile,
	bodyBytes []byte,
	canFallback bool,
) (int, usageMetrics, bool, []byte, error) {
	oaiReqBytes, isStream, model, err := translateAnthropicToOpenAIChatReq(bodyBytes, prof.Model, prof.Provider)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return http.StatusBadRequest, usageMetrics{}, false, nil, err
	}

	targetURL := joinUpstreamPath(baseURL, "/chat/completions", "")
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, targetURL, bytes.NewReader(oaiReqBytes))
	if err != nil {
		return http.StatusInternalServerError, usageMetrics{}, false, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	applyUpstreamAuth(req, prof)

	resp, err := g.client.Do(req)
	if err != nil {
		return http.StatusBadGateway, usageMetrics{}, canFallback, nil, err
	}
	defer resp.Body.Close()

	if shouldFallbackStatus(resp.StatusCode) && canFallback {
		errBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
		log.Printf("[gateway] upstream fallback: profile=%s protocol=%s %s %s -> %d", prof.ID, prof.Protocol, http.MethodPost, redactURLForLog(targetURL), resp.StatusCode)
		return resp.StatusCode, usageMetrics{}, true, errBytes, fmt.Errorf("upstream status %d", resp.StatusCode)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		log.Printf("[gateway] upstream error: profile=%s protocol=%s %s %s -> %d", prof.ID, prof.Protocol, http.MethodPost, redactURLForLog(targetURL), resp.StatusCode)
		errBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(resp.StatusCode)
		_, _ = w.Write(errBytes)
		return resp.StatusCode, usageMetrics{Model: model}, false, nil, nil
	}

	if isStream && strings.Contains(strings.ToLower(resp.Header.Get("Content-Type")), "text/event-stream") {
		u := streamOpenAIChatAsAnthropicSSE(w, resp.Body, model)
		return http.StatusOK, u, false, nil, nil
	}

	respBytes, err := io.ReadAll(resp.Body)
	if err != nil {
		return http.StatusBadGateway, usageMetrics{}, false, nil, err
	}
	anthBytes, u, err := translateOpenAIChatToAnthropicResp(respBytes, model)
	if err != nil {
		http.Error(w, "failed to translate upstream response", http.StatusBadGateway)
		return http.StatusBadGateway, usageMetrics{}, false, nil, err
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(anthBytes)
	return http.StatusOK, u, false, nil, nil
}

func (g *Gateway) dispatchOpenAIChatToAnthropic(
	ctx context.Context,
	w http.ResponseWriter,
	baseURL *url.URL,
	prof store.ModelProfile,
	bodyBytes []byte,
	canFallback bool,
) (int, usageMetrics, bool, []byte, error) {
	anthReqBytes, _, model, err := translateOpenAIChatToAnthropicReq(bodyBytes, prof.Model, prof.Provider)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return http.StatusBadRequest, usageMetrics{}, false, nil, err
	}
	// Force non-stream translation for OpenAI-client -> Anthropic path when needed,
	// or translate standard JSON response cleanly.
	var reqMap map[string]any
	if json.Unmarshal(anthReqBytes, &reqMap) == nil {
		reqMap["stream"] = false
		anthReqBytes, _ = json.Marshal(reqMap)
	}

	targetURL := joinUpstreamPath(baseURL, "/v1/messages", "")
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, targetURL, bytes.NewReader(anthReqBytes))
	if err != nil {
		return http.StatusInternalServerError, usageMetrics{}, false, nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("anthropic-version", "2023-06-01")
	applyUpstreamAuth(req, prof)

	resp, err := g.client.Do(req)
	if err != nil {
		return http.StatusBadGateway, usageMetrics{}, canFallback, nil, err
	}
	defer resp.Body.Close()

	if shouldFallbackStatus(resp.StatusCode) && canFallback {
		errBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
		log.Printf("[gateway] upstream fallback: profile=%s protocol=%s %s %s -> %d", prof.ID, prof.Protocol, http.MethodPost, redactURLForLog(targetURL), resp.StatusCode)
		return resp.StatusCode, usageMetrics{}, true, errBytes, fmt.Errorf("upstream status %d", resp.StatusCode)
	}
	respBytes, err := io.ReadAll(resp.Body)
	if err != nil {
		return http.StatusBadGateway, usageMetrics{}, false, nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		log.Printf("[gateway] upstream error: profile=%s protocol=%s %s %s -> %d", prof.ID, prof.Protocol, http.MethodPost, redactURLForLog(targetURL), resp.StatusCode)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(resp.StatusCode)
		_, _ = w.Write(respBytes)
		return resp.StatusCode, usageMetrics{Model: model}, false, nil, nil
	}
	oaiBytes, u, err := translateAnthropicToOpenAIChatResp(respBytes, model)
	if err != nil {
		http.Error(w, "failed to translate anthropic response", http.StatusBadGateway)
		return http.StatusBadGateway, usageMetrics{}, false, nil, err
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(oaiBytes)
	return http.StatusOK, u, false, nil, nil
}

func streamPassthroughSSE(w http.ResponseWriter, body io.Reader, fallbackModel string) usageMetrics {
	flusher, _ := w.(http.Flusher)
	u := usageMetrics{Model: fallbackModel}
	br := bufio.NewReaderSize(body, 32*1024)
	for {
		line, err := br.ReadString('\n')
		if len(line) > 0 {
			_, _ = io.WriteString(w, line)
			if flusher != nil {
				flusher.Flush()
			}
			trimmed := strings.TrimSpace(line)
			if strings.HasPrefix(trimmed, "data:") {
				payload := strings.TrimSpace(strings.TrimPrefix(trimmed, "data:"))
				if payload != "" && payload != "[DONE]" {
					extractUsageFromSSELine(payload, &u)
				}
			}
		}
		if err != nil {
			break
		}
	}
	return u
}

func (g *Gateway) recordUsage(sessionID string, prof store.ModelProfile, u usageMetrics, dur time.Duration, status int) {
	model := u.Model
	if model == "" {
		model = prof.Model
	}
	cost := EstimateCostUSD(prof.Provider, model, u.InputTokens, u.OutputTokens, u.CacheReadTokens)
	rec := store.TokenUsage{
		SessionID:        sessionID,
		ProfileID:        prof.ID,
		Provider:         prof.Provider,
		Model:            model,
		InputTokens:      u.InputTokens,
		OutputTokens:     u.OutputTokens,
		CacheReadTokens:  u.CacheReadTokens,
		EstimatedCostUSD: cost,
		LatencyMs:        dur.Milliseconds(),
		StatusCode:       status,
		CreatedAt:        time.Now().UTC(),
	}
	_, _ = g.store.InsertTokenUsage(context.Background(), rec)
	if g.bus != nil {
		g.bus.Publish(eventbus.Event{
			Type:      eventbus.EventUsageRecorded,
			SessionID: sessionID,
			Payload:   rec,
		})
	}
}

func (g *Gateway) authorize(ctx context.Context, profileID, tok string) (store.ModelProfile, string, bool) {
	g.mu.RLock()
	entry, ok := g.leases[tok]
	g.mu.RUnlock()
	if !ok || entry.profileID != profileID || subtle.ConstantTimeCompare([]byte(entry.token), []byte(tok)) != 1 {
		return store.ModelProfile{}, "", false
	}
	prof, err := g.store.GetProfile(ctx, profileID)
	if err != nil || !prof.Enabled {
		return store.ModelProfile{}, "", false
	}
	if prof.AuthHeader != store.AuthNone && prof.APIKey == "" {
		return store.ModelProfile{}, "", false
	}
	return prof, entry.sessionID, true
}

func splitProxyPath(path string) (profileID, rest string, ok bool) {
	trimmed, found := strings.CutPrefix(path, "/proxy/")
	if !found || trimmed == "" {
		return "", "", false
	}
	id, tail, hasSlash := strings.Cut(trimmed, "/")
	if id == "" {
		return "", "", false
	}
	if !hasSlash {
		return id, "/", true
	}
	return id, "/" + tail, true
}

func extractLeaseToken(r *http.Request) string {
	if tok, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer "); ok && tok != "" {
		return tok
	}
	if tok := r.Header.Get("x-api-key"); tok != "" {
		return tok
	}
	return r.Header.Get("api-key")
}

func applyUpstreamAuth(req *http.Request, prof store.ModelProfile) {
	req.Header.Del("Authorization")
	req.Header.Del("X-Api-Key")
	req.Header.Del("api-key")
	switch prof.AuthHeader {
	case store.AuthNone:
		return
	case store.AuthXAPIKey:
		req.Header.Set("x-api-key", prof.APIKey)
	default:
		req.Header.Set("Authorization", "Bearer "+prof.APIKey)
	}
}

func copySafeHeaders(dst, src http.Header) {
	for k, vals := range src {
		lk := strings.ToLower(k)
		switch lk {
		case "authorization", "x-api-key", "api-key", "host", "content-length", "connection":
			continue
		}
		for _, v := range vals {
			dst.Add(k, v)
		}
	}
}

func joinUpstreamPath(base *url.URL, restPath, rawQuery string) string {
	u := *base
	basePath := strings.TrimRight(base.Path, "/")
	// Avoid duplicating /v1 when baseURL already ends with /v1 and restPath starts with /v1/.
	if strings.HasSuffix(basePath, "/v1") && strings.HasPrefix(restPath, "/v1/") {
		restPath = strings.TrimPrefix(restPath, "/v1")
	}
	u.Path = basePath + restPath
	u.RawQuery = rawQuery
	return u.String()
}

func parseUpstreamURL(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, errors.New("upstream baseUrl must be http(s) with host")
	}
	return u, nil
}

func shouldFallbackStatus(code int) bool {
	return code == http.StatusTooManyRequests || code >= 500
}

// redactURLForLog strips query parameters and userinfo so API keys never reach logs.
func redactURLForLog(raw string) string {
	u, err := url.Parse(raw)
	if err != nil {
		return "<invalid-url>"
	}
	return fmt.Sprintf("%s://%s%s", u.Scheme, u.Host, u.Path)
}

package gateway

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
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

// LeaseOptions configures optional task-scoped claims and TTL on an issued gateway lease.
type LeaseOptions struct {
	TaskScope     string
	ReadOnly      bool
	TTL           time.Duration
	Investigation bool
}

// Lease is an ephemeral 256-bit credential scoped to one session/task and profile.
type Lease struct {
	Token              string     `json:"token"`
	ProfileID          string     `json:"profileId"`
	SessionID          string     `json:"sessionId,omitempty"`
	WorkspaceSessionID string     `json:"workspaceSessionId,omitempty"`
	TaskScope          string     `json:"taskScope,omitempty"`
	ReadOnly           bool       `json:"readOnly,omitempty"`
	Model              string     `json:"model,omitempty"`
	ProxyPath          string     `json:"proxyPath"`
	IssuedAt           time.Time  `json:"issuedAt"`
	ExpiresAt          *time.Time `json:"expiresAt,omitempty"`
	Revoke             func()     `json:"-"`
}

type leaseEntry struct {
	token              string
	profileID          string
	workspaceSessionID string
	taskScope          string
	readOnly           bool
	issuedAt           time.Time
	expiresAt          time.Time // zero means no wall-clock expiration
	route              *investigationRoute
}

// Pin only routing fields. Never retain profile API keys in lease records.
type investigationRoute struct {
	track, provider, protocol, baseURL, model, authHeader string
}

func routeFor(p store.ModelProfile) investigationRoute {
	return investigationRoute{p.Track, p.Provider, p.Protocol, p.BaseURL, p.Model, p.AuthHeader}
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

// Gateway routes /proxy/<profileID>/... requests with ephemeral 256-bit Lease
// Tokens, four-protocol native passthrough, same-protocol fallback chains, and
// SQLite usage accounting.
type Gateway struct {
	store  *store.Store
	bus    *eventbus.Bus
	client *http.Client

	mu     sync.RWMutex
	leases map[string]leaseEntry
}

// New initializes the Gateway and seeds built-in presets into st.
func New(ctx context.Context, st *store.Store, bus *eventbus.Bus) (*Gateway, error) {
	for _, p := range DefaultProfiles() {
		if err := st.SeedProfile(ctx, p); err != nil {
			return nil, fmt.Errorf("gateway: seed preset %s: %w", p.ID, err)
		}
	}
	var transport http.RoundTripper
	if dt, ok := http.DefaultTransport.(*http.Transport); ok && dt != nil {
		cloned := dt.Clone()
		cloned.ResponseHeaderTimeout = 2 * time.Minute
		transport = cloned
	} else {
		transport = &http.Transport{
			Proxy:                 http.ProxyFromEnvironment,
			ResponseHeaderTimeout: 2 * time.Minute,
		}
	}
	return &Gateway{
		store: st,
		bus:   bus,
		client: &http.Client{
			Timeout:   0, // No whole-body cap so long reasoning/tool SSE streams are never truncated; governed by r.Context().
			Transport: transport,
		},
		leases: make(map[string]leaseEntry),
	}, nil
}

// IssueLease mints a cryptographically random 256-bit Lease Token bound to profileID.
// Track 1 subscription profiles are rejected with ErrSubscriptionNativeOnly because
// official CLIs (`claude`, `codex`) authenticate natively without token scraping.
func (g *Gateway) IssueLease(ctx context.Context, profileID, sessionID string) (Lease, error) {
	return g.IssueLeaseWithOptions(ctx, profileID, sessionID, LeaseOptions{})
}

// IssueLeaseWithOptions mints a cryptographically random 256-bit Lease Token bound to
// profileID and explicit trusted LeaseClaims (WorkspaceSessionID, TaskScope, ReadOnly) + optional TTL.
func (g *Gateway) IssueLeaseWithOptions(ctx context.Context, profileID, sessionID string, opts LeaseOptions) (Lease, error) {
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
	wsID := strings.TrimSpace(sessionID)
	taskScope := strings.TrimSpace(opts.TaskScope)
	if taskScope == "" {
		taskScope = wsID
	}
	var route *investigationRoute
	if opts.Investigation {
		if wsID == "" || strings.TrimSpace(opts.TaskScope) == "" || opts.TTL < time.Second ||
			opts.TTL > 15*time.Minute || opts.TTL%time.Second != 0 {
			return Lease{}, errors.New("gateway: invalid investigation identity or lifetime")
		}
		opts.ReadOnly = true
		pinned := routeFor(p)
		route = &pinned
	}
	var expiresAt time.Time
	var expiresPtr *time.Time
	if opts.TTL > 0 {
		expiresAt = now.Add(opts.TTL)
		expCopy := expiresAt
		expiresPtr = &expCopy
	}

	g.mu.Lock()
	g.leases[tok] = leaseEntry{
		token:              tok,
		profileID:          profileID,
		workspaceSessionID: wsID,
		taskScope:          taskScope,
		readOnly:           opts.ReadOnly,
		issuedAt:           now,
		expiresAt:          expiresAt,
		route:              route,
	}
	g.mu.Unlock()

	var once sync.Once
	revoke := func() {
		once.Do(func() {
			g.RevokeLease(tok)
		})
	}

	return Lease{
		Token:              tok,
		ProfileID:          profileID,
		SessionID:          wsID,
		WorkspaceSessionID: wsID,
		TaskScope:          taskScope,
		ReadOnly:           opts.ReadOnly,
		Model:              p.Model,
		ProxyPath:          "/proxy/" + profileID,
		IssuedAt:           now,
		ExpiresAt:          expiresPtr,
		Revoke:             revoke,
	}, nil
}

// LookupLease returns the active (non-expired, non-revoked) lease metadata for token.
func (g *Gateway) LookupLease(token string) (Lease, bool) {
	if token == "" {
		return Lease{}, false
	}
	g.mu.RLock()
	entry, ok := g.leases[token]
	g.mu.RUnlock()
	if !ok || subtle.ConstantTimeCompare([]byte(entry.token), []byte(token)) != 1 {
		return Lease{}, false
	}
	if !entry.expiresAt.IsZero() && !time.Now().Before(entry.expiresAt) {
		g.RevokeLease(token)
		return Lease{}, false
	}
	var expPtr *time.Time
	if !entry.expiresAt.IsZero() {
		t := entry.expiresAt
		expPtr = &t
	}
	return Lease{
		Token:              entry.token,
		ProfileID:          entry.profileID,
		SessionID:          entry.workspaceSessionID,
		WorkspaceSessionID: entry.workspaceSessionID,
		TaskScope:          entry.taskScope,
		ReadOnly:           entry.readOnly,
		ProxyPath:          "/proxy/" + entry.profileID,
		IssuedAt:           entry.issuedAt,
		ExpiresAt:          expPtr,
	}, true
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
			OK:        false,
			Track:     p.Track,
			Protocol:  p.Protocol,
			LatencyMs: time.Since(start).Milliseconds(),
			Message:   "Legacy CLI subscription profile is deprecated; configure an API key or external gateway profile",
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

	trimmedPath := strings.TrimRight(u.Path, "/")
	probeURL := strings.TrimRight(u.String(), "/")
	if !strings.HasSuffix(trimmedPath, "/models") {
		if isVersionSegment(lastPathSegment(trimmedPath)) {
			probeURL += "/models"
		} else if p.Protocol == store.ProtocolGoogle {
			probeURL += "/v1beta/models"
		} else {
			probeURL += "/v1/models"
		}
	}
	reqCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, probeURL, nil)
	if err != nil {
		return TestResult{OK: false, Track: p.Track, Protocol: p.Protocol, Message: RedactSecretFromMessage(err.Error(), p.APIKey)}, nil
	}
	applyUpstreamAuth(req, p)
	if p.Protocol == store.ProtocolAnthropic {
		req.Header.Set("anthropic-version", "2023-06-01")
	}

	resp, err := g.client.Do(req)
	lat := time.Since(start).Milliseconds()
	if err != nil {
		return TestResult{OK: false, Track: p.Track, Protocol: p.Protocol, LatencyMs: lat, Message: RedactSecretFromMessage(err.Error(), p.APIKey)}, nil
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
		primary, lease, ok := g.authorize(r.Context(), profileID, tok)
		if !ok {
			http.Error(w, "unauthorized: invalid or revoked lease token", http.StatusUnauthorized)
			return
		}

		sessionID := lease.taskScope
		if lease.route != nil {
			ctx, cancel := context.WithDeadline(r.Context(), lease.expiresAt)
			defer cancel()
			r = r.WithContext(ctx)
			primary.FallbackIDs = nil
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
			status, usage, retryable, errResp, err := g.dispatchOnce(r.Context(), w, r, prof, restPath, bodyBytes, idx < len(candidates)-1, lease.route != nil)
			if err == nil && !retryable {
				g.recordUsage(sessionID, prof, usage, time.Since(start), status)
				return
			}
			lastStatus = status
			lastBody = errResp
			lastErr = err
			if !retryable {
				if err != nil && lease.route != nil {
					http.Error(w, "investigation upstream request failed", http.StatusBadGateway)
				}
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
		// Only fall back across profiles speaking the exact same wire protocol;
		// cross-protocol fallback is orchestrated by the Vercel AI SDK v6 layer.
		if fb.Protocol != primary.Protocol {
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

// dispatchOnce executes a single native-passthrough upstream attempt across
// Anthropic, OpenAI Responses, OpenAI Chat Completions, and Google Gemini.
func (g *Gateway) dispatchOnce(
	ctx context.Context,
	w http.ResponseWriter,
	origReq *http.Request,
	prof store.ModelProfile,
	restPath string,
	bodyBytes []byte,
	canFallback bool,
	restricted bool,
) (status int, usage usageMetrics, retryable bool, errBody []byte, err error) {
	baseURL, err := parseUpstreamURL(prof.BaseURL)
	if err != nil {
		return http.StatusBadGateway, usageMetrics{}, canFallback, nil, err
	}

	// Minimal defensive schema normalization for third-party Anthropic-compatible
	// upstreams (DeepSeek, Kimi, Zhipu GLM, Qwen, MiniMax).
	isAnthropicMessages := strings.HasSuffix(restPath, "/messages")
	if origReq.Method == http.MethodPost && isAnthropicMessages && prof.Protocol == store.ProtocolAnthropic && strings.ToLower(prof.Provider) != "anthropic" {
		bodyBytes = sanitizeAnthropicRequestForCompatibleUpstream(bodyBytes)
	}

	targetURL := joinUpstreamPath(baseURL, restPath, origReq.URL.RawQuery, prof.Protocol)
	outReq, err := http.NewRequestWithContext(ctx, origReq.Method, targetURL, bytes.NewReader(bodyBytes))
	if err != nil {
		return http.StatusInternalServerError, usageMetrics{}, false, nil, err
	}
	copySafeHeaders(outReq.Header, origReq.Header)
	applyUpstreamAuth(outReq, prof)
	if prof.Protocol == store.ProtocolAnthropic && outReq.Header.Get("anthropic-version") == "" {
		outReq.Header.Set("anthropic-version", "2023-06-01")
	}

	client := g.client
	if restricted {
		// A 307/308 must not forward the prompt to an unapproved endpoint.
		pinned := *client
		pinned.CheckRedirect = func(*http.Request, []*http.Request) error {
			return errors.New("gateway: investigation redirects disabled")
		}
		client = &pinned
	}
	resp, err := client.Do(outReq)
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

	fallbackModel := prof.Model
	if prof.Protocol == store.ProtocolGoogle {
		if urlModel := extractGoogleModelFromPath(restPath); urlModel != "" {
			fallbackModel = urlModel
		}
	}

	if strings.Contains(strings.ToLower(resp.Header.Get("Content-Type")), "text/event-stream") {
		w.WriteHeader(resp.StatusCode)
		u := streamPassthroughSSE(w, resp.Body, fallbackModel)
		return resp.StatusCode, u, false, nil, nil
	}

	respBytes, err := io.ReadAll(resp.Body)
	if err != nil {
		return http.StatusBadGateway, usageMetrics{}, false, nil, err
	}
	u := extractUsageFromJSON(respBytes, fallbackModel)
	w.WriteHeader(resp.StatusCode)
	_, _ = w.Write(respBytes)
	return resp.StatusCode, u, false, nil, nil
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
	inputTokens := u.TotalInputTokens()
	cost := EstimateCostUSD(prof.Provider, model, inputTokens, u.OutputTokens, u.CacheReadTokens)
	rec := store.TokenUsage{
		SessionID:        sessionID,
		ProfileID:        prof.ID,
		Provider:         prof.Provider,
		Model:            model,
		InputTokens:      inputTokens,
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

func (g *Gateway) authorize(ctx context.Context, profileID, tok string) (store.ModelProfile, leaseEntry, bool) {
	g.mu.RLock()
	entry, ok := g.leases[tok]
	g.mu.RUnlock()
	if !ok || entry.profileID != profileID || subtle.ConstantTimeCompare([]byte(entry.token), []byte(tok)) != 1 {
		return store.ModelProfile{}, leaseEntry{}, false
	}
	if !entry.expiresAt.IsZero() && !time.Now().Before(entry.expiresAt) {
		g.RevokeLease(tok)
		return store.ModelProfile{}, leaseEntry{}, false
	}
	prof, err := g.store.GetProfile(ctx, profileID)
	if err != nil || !prof.Enabled || (entry.route != nil && routeFor(prof) != *entry.route) {
		return store.ModelProfile{}, leaseEntry{}, false
	}
	if prof.AuthHeader != store.AuthNone && prof.APIKey == "" {
		return store.ModelProfile{}, leaseEntry{}, false
	}
	return prof, entry, true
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
	if tok := r.Header.Get("x-goog-api-key"); tok != "" {
		return tok
	}
	if tok := r.Header.Get("api-key"); tok != "" {
		return tok
	}
	return r.URL.Query().Get("key")
}

func applyUpstreamAuth(req *http.Request, prof store.ModelProfile) {
	req.Header.Del("Authorization")
	req.Header.Del("X-Api-Key")
	req.Header.Del("X-Goog-Api-Key")
	req.Header.Del("api-key")
	switch prof.AuthHeader {
	case store.AuthNone:
		return
	case store.AuthXAPIKey:
		req.Header.Set("x-api-key", prof.APIKey)
	case store.AuthXGoogAPIKey:
		req.Header.Set("x-goog-api-key", prof.APIKey)
	default:
		req.Header.Set("Authorization", "Bearer "+prof.APIKey)
	}
}

func copySafeHeaders(dst, src http.Header) {
	for k, vals := range src {
		lk := strings.ToLower(k)
		switch lk {
		case "authorization", "x-api-key", "x-goog-api-key", "api-key", "host", "content-length", "connection":
			continue
		}
		for _, v := range vals {
			dst.Add(k, v)
		}
	}
}

func joinUpstreamPath(base *url.URL, restPath, rawQuery, protocol string) string {
	u := *base
	basePath := strings.TrimRight(base.Path, "/")
	if restPath == "" {
		restPath = "/"
	} else if !strings.HasPrefix(restPath, "/") {
		restPath = "/" + restPath
	}

	baseVer := lastPathSegment(basePath)
	restFirst := firstPathSegment(restPath)
	baseHasVer := isVersionSegment(baseVer)
	restHasVer := isVersionSegment(restFirst)

	if baseHasVer && restHasVer {
		// Deduplicate overlapping version prefixes (/v1, /v1beta, /v1alpha, /vN)
		// and never append /v1 onto a versioned upstream base like Zhipu /v4.
		trimmed := strings.TrimPrefix(restPath, "/"+restFirst)
		restPath = trimmed
	} else if !baseHasVer && !restHasVer && restPath != "/" {
		// Auto-prepend the protocol's canonical version prefix only when neither
		// the upstream base URL nor restPath specifies a version segment.
		switch protocol {
		case store.ProtocolGoogle:
			restPath = "/v1beta" + restPath
		case store.ProtocolAnthropic, store.ProtocolOpenAIResponses, store.ProtocolOpenAIChat:
			restPath = "/v1" + restPath
		}
	}

	u.Path = basePath + restPath
	cleanQuery := stripSensitiveQueryParams(rawQuery)
	switch {
	case base.RawQuery != "" && cleanQuery != "":
		u.RawQuery = base.RawQuery + "&" + cleanQuery
	case cleanQuery != "":
		u.RawQuery = cleanQuery
	default:
		u.RawQuery = base.RawQuery
	}
	return u.String()
}

// isVersionSegment reports whether seg is an API version segment such as
// v1, v2, v4, v1beta, v1alpha, or v1beta1.
func isVersionSegment(seg string) bool {
	s := strings.ToLower(seg)
	if len(s) < 2 || s[0] != 'v' {
		return false
	}
	i := 1
	for i < len(s) && s[i] >= '0' && s[i] <= '9' {
		i++
	}
	if i == 1 {
		return false
	}
	rem := s[i:]
	if rem == "" {
		return true
	}
	for _, tag := range []string{"alpha", "beta"} {
		if tail, ok := strings.CutPrefix(rem, tag); ok {
			for j := 0; j < len(tail); j++ {
				if tail[j] < '0' || tail[j] > '9' {
					return false
				}
			}
			return true
		}
	}
	return false
}

func lastPathSegment(p string) string {
	p = strings.TrimRight(p, "/")
	if p == "" {
		return ""
	}
	if idx := strings.LastIndexByte(p, '/'); idx >= 0 {
		return p[idx+1:]
	}
	return p
}

func firstPathSegment(p string) string {
	p = strings.TrimLeft(p, "/")
	if p == "" {
		return ""
	}
	if idx := strings.IndexByte(p, '/'); idx >= 0 {
		return p[:idx]
	}
	return p
}

// stripSensitiveQueryParams removes any ?key=... parameter so lease tokens
// supplied via query string can never leak to upstream providers.
func stripSensitiveQueryParams(rawQuery string) string {
	if rawQuery == "" {
		return ""
	}
	if !strings.Contains(strings.ToLower(rawQuery), "key=") {
		return rawQuery
	}
	q, err := url.ParseQuery(rawQuery)
	if err != nil {
		return ""
	}
	for k := range q {
		if strings.EqualFold(k, "key") {
			q.Del(k)
		}
	}
	return q.Encode()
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

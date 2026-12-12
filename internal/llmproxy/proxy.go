package llmproxy

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"sync"
)

var (
	ErrProfileNotFound = errors.New("未找到指定的模型 Profile")
	ErrProfileNoKey    = errors.New("该模型 Profile 尚未配置 API Key")
)

// Lease is a single-session localhost credential for one harness invocation.
type Lease struct {
	ProfileID string
	Token     string
	Model     string
	Revoke    func()
}

type leaseEntry struct {
	profileID string
	token     string
}

// Gateway routes localhost Anthropic-compatible requests to configured model
// providers, swapping ephemeral session tokens for real API keys in memory.
type Gateway struct {
	mu       sync.RWMutex
	order    []string
	profiles map[string]Profile
	leases   map[string]leaseEntry
}

// New creates a Gateway preloaded with the given profiles.
func New(presets ...Profile) *Gateway {
	g := &Gateway{
		profiles: make(map[string]Profile, len(presets)),
		leases:   make(map[string]leaseEntry),
	}
	for _, p := range presets {
		g.UpsertProfile(p)
	}
	return g
}

// UpsertProfile adds or replaces a profile.
func (g *Gateway) UpsertProfile(p Profile) {
	if p.AuthHeader == "" {
		p.AuthHeader = AuthBearer
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if _, exists := g.profiles[p.ID]; !exists {
		g.order = append(g.order, p.ID)
	}
	g.profiles[p.ID] = p
}

// Configure updates an existing profile's endpoint, model, and (when non-empty)
// API key, or creates a custom profile if id does not exist yet.
func (g *Gateway) Configure(id, baseURL, apiKey, model string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	p, exists := g.profiles[id]
	if !exists {
		p = Profile{ID: id, Name: id, AuthHeader: AuthBearer}
		g.order = append(g.order, id)
	}
	if baseURL != "" {
		p.BaseURL = strings.TrimRight(baseURL, "/")
	}
	if apiKey != "" {
		p.APIKey = apiKey
	}
	if model != "" {
		p.Model = model
	}
	g.profiles[id] = p
}

// ListProfiles returns safe summaries (never raw API keys) in insertion order.
func (g *Gateway) ListProfiles() []ProfileSummary {
	g.mu.RLock()
	defer g.mu.RUnlock()
	out := make([]ProfileSummary, 0, len(g.order))
	for _, id := range g.order {
		p := g.profiles[id]
		out = append(out, ProfileSummary{
			ID:         p.ID,
			Name:       p.Name,
			BaseURL:    p.BaseURL,
			Model:      p.Model,
			AuthHeader: p.AuthHeader,
			HasAPIKey:  p.APIKey != "",
		})
	}
	return out
}

// IssueLease mints an ephemeral 256-bit token bound to profileID.
func (g *Gateway) IssueLease(profileID string) (Lease, error) {
	g.mu.RLock()
	p, ok := g.profiles[profileID]
	g.mu.RUnlock()
	if !ok {
		return Lease{}, fmt.Errorf("%w: %s", ErrProfileNotFound, profileID)
	}
	if p.APIKey == "" {
		return Lease{}, fmt.Errorf("%w: %s", ErrProfileNoKey, p.Name)
	}
	if _, err := parseUpstream(p.BaseURL); err != nil {
		return Lease{}, fmt.Errorf("invalid baseUrl for %s: %w", profileID, err)
	}

	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return Lease{}, err
	}
	tok := hex.EncodeToString(buf)

	g.mu.Lock()
	g.leases[tok] = leaseEntry{profileID: profileID, token: tok}
	g.mu.Unlock()

	var once sync.Once
	return Lease{
		ProfileID: profileID,
		Token:     tok,
		Model:     p.Model,
		Revoke: func() {
			once.Do(func() {
				g.mu.Lock()
				delete(g.leases, tok)
				g.mu.Unlock()
			})
		},
	}, nil
}

// ClaudeEnv builds session-scoped environment overrides for Claude Code so it
// routes through the local gateway without ever seeing the real API key.
func ClaudeEnv(baseAddr string, lease Lease) []string {
	env := []string{
		"ANTHROPIC_BASE_URL=http://" + baseAddr + "/proxy/" + lease.ProfileID,
		"ANTHROPIC_AUTH_TOKEN=" + lease.Token,
		"ANTHROPIC_API_KEY=",
	}
	if lease.Model != "" {
		env = append(env, "ANTHROPIC_MODEL="+lease.Model)
	}
	return env
}

// Handler serves /proxy/<profileID>/... for localhost harness sessions.
func (g *Gateway) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		profileID, restPath, ok := splitProxyPath(r.URL.Path)
		if !ok {
			http.NotFound(w, r)
			return
		}
		tok := extractToken(r)
		if tok == "" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		profile, ok := g.authorize(profileID, tok)
		if !ok {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		target, err := parseUpstream(profile.BaseURL)
		if err != nil {
			http.Error(w, "bad gateway configuration", http.StatusBadGateway)
			return
		}

		proxy := &httputil.ReverseProxy{
			FlushInterval: -1, // stream SSE frames immediately
			Director: func(req *http.Request) {
				req.URL.Scheme = target.Scheme
				req.URL.Host = target.Host
				req.URL.Path = strings.TrimRight(target.Path, "/") + restPath
				req.URL.RawPath = ""
				req.Host = target.Host
				req.Header.Del("Authorization")
				req.Header.Del("X-Api-Key")
				if profile.AuthHeader == AuthXAPIKey {
					req.Header.Set("x-api-key", profile.APIKey)
				} else {
					req.Header.Set("Authorization", "Bearer "+profile.APIKey)
				}
			},
			ErrorHandler: func(rw http.ResponseWriter, _ *http.Request, _ error) {
				http.Error(rw, "upstream request failed", http.StatusBadGateway)
			},
		}
		proxy.ServeHTTP(w, r)
	})
}

func (g *Gateway) authorize(profileID, tok string) (Profile, bool) {
	g.mu.RLock()
	defer g.mu.RUnlock()
	entry, ok := g.leases[tok]
	if !ok || entry.profileID != profileID || subtle.ConstantTimeCompare([]byte(entry.token), []byte(tok)) != 1 {
		return Profile{}, false
	}
	p, ok := g.profiles[profileID]
	if !ok || p.APIKey == "" {
		return Profile{}, false
	}
	return p, true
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

func extractToken(r *http.Request) string {
	if tok, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer "); ok && tok != "" {
		return tok
	}
	return r.Header.Get("x-api-key")
}

func parseUpstream(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return nil, errors.New("upstream URL must be http(s) with host")
	}
	return u, nil
}

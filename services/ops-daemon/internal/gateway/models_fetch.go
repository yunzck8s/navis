package gateway

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

// FetchedModel describes a discovered upstream model entry normalized across
// OpenAI, Anthropic, Gemini, and Chinese Coding Plan endpoints.
type FetchedModel struct {
	ID             string `json:"id"`
	DisplayName    string `json:"displayName,omitempty"`
	MaxContextSize int    `json:"maxContextSize,omitempty"`
}

// ModelProbeStep records one candidate URL attempt during model discovery.
type ModelProbeStep struct {
	URL    string `json:"url"`
	Status int    `json:"status,omitempty"`
	OK     bool   `json:"ok"`
	Error  string `json:"error,omitempty"`
}

// FetchModelsDraftReq allows probing /models for an unsaved profile draft.
type FetchModelsDraftReq struct {
	ID         string `json:"id,omitempty"`
	BaseURL    string `json:"baseUrl"`
	Protocol   string `json:"protocol"`
	AuthHeader string `json:"authHeader"`
	APIKey     string `json:"apiKey,omitempty"`
	Provider   string `json:"provider,omitempty"`
}

// FetchModelsResult returns normalized model list + probe diagnostics.
type FetchModelsResult struct {
	OK         bool             `json:"ok"`
	Track      string           `json:"track,omitempty"`
	Protocol   string           `json:"protocol,omitempty"`
	Status     int              `json:"status,omitempty"`
	LatencyMs  int64            `json:"latencyMs"`
	Models     []FetchedModel   `json:"models"`
	ProbeSteps []ModelProbeStep `json:"probeSteps"`
	Message    string           `json:"message"`
}

var compatBaseSuffixes = []string{
	"/api/claudecode",
	"/api/anthropic",
	"/apps/anthropic",
	"/api/coding",
	"/claudecode",
	"/anthropic",
	"/step_plan",
	"/coding",
	"/claude",
}

// BuildModelsProbeCandidates derives ordered deduplicated /models URL candidates
// following Kimi Code Desktop's suffix-stripping fallback strategy.
func BuildModelsProbeCandidates(rawBaseURL string) ([]string, error) {
	return buildModelsProbeCandidatesForProtocol(rawBaseURL, "")
}

func buildModelsProbeCandidatesForProtocol(rawBaseURL, protocol string) ([]string, error) {
	u, err := parseUpstreamURL(rawBaseURL)
	if err != nil {
		return nil, err
	}
	base := strings.TrimRight(u.String(), "/")
	var candidates []string
	seen := make(map[string]bool)
	add := func(candidate string) {
		if candidate != "" && !seen[candidate] {
			seen[candidate] = true
			candidates = append(candidates, candidate)
		}
	}

	if strings.HasSuffix(base, "/models") {
		add(base)
		return candidates, nil
	}

	trimmedPath := strings.TrimRight(u.Path, "/")
	isGoogle := protocol == store.ProtocolGoogle || strings.Contains(strings.ToLower(u.Host), "googleapis.com")

	// Primary candidates using raw base URL
	if isVersionSegment(lastPathSegment(trimmedPath)) {
		add(base + "/models")
	} else if isGoogle {
		add(base + "/v1beta/models")
		add(base + "/models")
	} else {
		add(base + "/v1/models")
		add(base + "/models")
	}

	// Fallback candidates stripping Anthropic/Coding-Plan compat suffixes
	if !isGoogle {
		for _, sfx := range compatBaseSuffixes {
			if strings.HasSuffix(strings.ToLower(trimmedPath), sfx) {
				stripped := strings.TrimRight(trimmedPath[:len(trimmedPath)-len(sfx)], "/")
				uCopy := *u
				uCopy.Path = stripped
				strippedBase := strings.TrimRight(uCopy.String(), "/")
				add(strippedBase + "/v1/models")
				add(strippedBase + "/models")
				break
			}
		}
	}
	return candidates, nil
}

// RedactSecretFromMessage removes raw secret occurrences from diagnostic strings.
func RedactSecretFromMessage(msg, secret string) string {
	s := strings.TrimSpace(secret)
	if s == "" || msg == "" {
		return msg
	}
	return strings.ReplaceAll(msg, s, "[REDACTED]")
}

// ParseModelsListResponse extracts model IDs, display names, and context limits
// from OpenAI (`{data:[...]}`) or Gemini/Anthropic (`{models:[...]}`) payloads.
func ParseModelsListResponse(body []byte) []FetchedModel {
	var raw struct {
		Data   []json.RawMessage `json:"data"`
		Models []json.RawMessage `json:"models"`
	}
	if json.Unmarshal(body, &raw) != nil {
		return nil
	}
	items := raw.Data
	if len(items) == 0 {
		items = raw.Models
	}
	if len(items) == 0 {
		return nil
	}

	seen := make(map[string]bool)
	out := make([]FetchedModel, 0, len(items))
	for _, itemRaw := range items {
		var item map[string]any
		if json.Unmarshal(itemRaw, &item) != nil {
			continue
		}
		id := pickString(item, "id", "slug", "name")
		id = strings.TrimPrefix(id, "models/")
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true

		displayName := pickString(item, "display_name", "displayName", "name")
		if strings.HasPrefix(displayName, "models/") {
			displayName = strings.TrimPrefix(displayName, "models/")
		}
		ctxSize := extractContextSizeFromModelItem(item)
		out = append(out, FetchedModel{
			ID:             id,
			DisplayName:    displayName,
			MaxContextSize: ctxSize,
		})
	}
	return out
}

func pickString(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if v, ok := m[k]; ok {
			if s, ok := v.(string); ok && strings.TrimSpace(s) != "" {
				return strings.TrimSpace(s)
			}
		}
	}
	return ""
}

func parseContextTokenValue(v any) int {
	if v == nil {
		return 0
	}
	switch n := v.(type) {
	case float64:
		if n > 0 {
			return int(math.Round(n))
		}
	case int:
		if n > 0 {
			return n
		}
	case int64:
		if n > 0 {
			return int(n)
		}
	case string:
		s := strings.TrimSpace(strings.ToUpper(strings.ReplaceAll(n, ",", "")))
		if s == "" {
			return 0
		}
		if strings.HasSuffix(s, "M") {
			if f, err := strconv.ParseFloat(strings.TrimSpace(strings.TrimSuffix(s, "M")), 64); err == nil && f > 0 {
				return int(math.Round(f * 1_000_000))
			}
		} else if strings.HasSuffix(s, "K") {
			if f, err := strconv.ParseFloat(strings.TrimSpace(strings.TrimSuffix(s, "K")), 64); err == nil && f > 0 {
				return int(math.Round(f * 1_000))
			}
		} else if val, err := strconv.Atoi(s); err == nil && val > 0 {
			return val
		}
	}
	return 0
}

func pickPositiveInt(m map[string]any, keys ...string) int {
	if m == nil {
		return 0
	}
	for _, k := range keys {
		if v, ok := m[k]; ok {
			if parsed := parseContextTokenValue(v); parsed > 0 {
				return parsed
			}
		}
	}
	return 0
}

func extractContextSizeFromModelItem(item map[string]any) int {
	topKeys := []string{
		"max_context_size",
		"max_context_tokens",
		"max_context_length",
		"max_context_window",
		"context_length",
		"context_window",
		"context_size",
		"max_model_len",
		"max_input_tokens",
		"input_token_limit",
		"inputTokenLimit",
		"max_prompt_tokens",
		"max_seq_len",
		"n_ctx",
	}
	if n := pickPositiveInt(item, topKeys...); n > 0 {
		return n
	}

	nestedKeys := []string{
		"context",
		"max_context_window_tokens",
		"max_context_length",
		"max_context_tokens",
		"max_context_size",
		"max_input_tokens",
		"max_prompt_tokens",
		"context_length",
		"context_window",
	}
	for _, subKey := range []string{"limits", "top_provider", "architecture"} {
		if sub, ok := item[subKey].(map[string]any); ok {
			if n := pickPositiveInt(sub, nestedKeys...); n > 0 {
				return n
			}
		}
	}
	if caps, ok := item["capabilities"].(map[string]any); ok {
		if n := pickPositiveInt(caps, nestedKeys...); n > 0 {
			return n
		}
		if limits, ok := caps["limits"].(map[string]any); ok {
			if n := pickPositiveInt(limits, nestedKeys...); n > 0 {
				return n
			}
		}
	}
	return 0
}

// FetchProfileModels probes the configured profile's /models endpoint using
// stored credentials (never exposing raw API key back to clients).
func (g *Gateway) FetchProfileModels(ctx context.Context, profileID string) (FetchModelsResult, error) {
	p, err := g.store.GetProfile(ctx, profileID)
	if err != nil {
		return FetchModelsResult{}, err
	}
	if p.Track == store.TrackSubscription || p.Protocol == store.ProtocolNativeCLI {
		return FetchModelsResult{
			OK:       true,
			Track:    p.Track,
			Protocol: p.Protocol,
			Models:   nil,
			Message:  "Native CLI subscription profile does not use HTTP /models probing.",
		}, nil
	}
	return g.fetchWithProfile(ctx, p), nil
}

// FetchDraftModels probes /models for an unsaved form configuration (optionally
// reusing the stored key from req.ID when req.APIKey is omitted).
func (g *Gateway) FetchDraftModels(ctx context.Context, req FetchModelsDraftReq) FetchModelsResult {
	p := store.ModelProfile{
		ID:         req.ID,
		Track:      store.TrackAPIKey,
		Provider:   req.Provider,
		Protocol:   req.Protocol,
		BaseURL:    req.BaseURL,
		AuthHeader: req.AuthHeader,
		APIKey:     req.APIKey,
	}
	if strings.TrimSpace(p.APIKey) == "" && strings.TrimSpace(req.ID) != "" {
		if saved, err := g.store.GetProfile(ctx, req.ID); err == nil {
			p.APIKey = saved.APIKey
			if p.AuthHeader == "" {
				p.AuthHeader = saved.AuthHeader
			}
			if p.Protocol == "" {
				p.Protocol = saved.Protocol
			}
			if p.BaseURL == "" {
				p.BaseURL = saved.BaseURL
			}
		}
	}
	if p.Protocol == "" {
		p.Protocol = store.ProtocolAnthropic
	}
	if p.AuthHeader == "" {
		if p.Protocol == store.ProtocolGoogle {
			p.AuthHeader = store.AuthXGoogAPIKey
		} else {
			p.AuthHeader = store.AuthBearer
		}
	}
	return g.fetchWithProfile(ctx, p)
}

func (g *Gateway) fetchWithProfile(ctx context.Context, p store.ModelProfile) FetchModelsResult {
	start := time.Now()
	if p.AuthHeader != store.AuthNone && strings.TrimSpace(p.APIKey) == "" {
		return FetchModelsResult{
			OK:        false,
			Track:     p.Track,
			Protocol:  p.Protocol,
			LatencyMs: time.Since(start).Milliseconds(),
			Message:   "API key is not configured",
		}
	}
	candidates, err := buildModelsProbeCandidatesForProtocol(p.BaseURL, p.Protocol)
	if err != nil {
		return FetchModelsResult{
			OK:        false,
			Track:     p.Track,
			Protocol:  p.Protocol,
			LatencyMs: time.Since(start).Milliseconds(),
			Message:   err.Error(),
		}
	}

	steps := make([]ModelProbeStep, 0, len(candidates))
	var lastStatus int
	var lastMsg string

	for _, candidateURL := range candidates {
		reqCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
		req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, candidateURL, nil)
		if err != nil {
			cancel()
			steps = append(steps, ModelProbeStep{URL: candidateURL, OK: false, Error: err.Error()})
			lastMsg = err.Error()
			continue
		}
		applyUpstreamAuth(req, p)
		if p.Protocol == store.ProtocolAnthropic {
			req.Header.Set("anthropic-version", "2023-06-01")
		}

		resp, err := g.client.Do(req)
		if err != nil {
			cancel()
			redacted := RedactSecretFromMessage(err.Error(), p.APIKey)
			steps = append(steps, ModelProbeStep{URL: candidateURL, OK: false, Error: redacted})
			lastMsg = redacted
			continue
		}
		bodyBytes, readErr := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
		resp.Body.Close()
		cancel()

		lastStatus = resp.StatusCode
		if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
			uParsed, _ := url.Parse(candidateURL)
			host := ""
			if uParsed != nil {
				host = uParsed.Host
			}
			msg := fmt.Sprintf("HTTP %d from %s", resp.StatusCode, host)
			steps = append(steps, ModelProbeStep{URL: candidateURL, Status: resp.StatusCode, OK: false, Error: msg})
			return FetchModelsResult{
				OK:         false,
				Track:      p.Track,
				Protocol:   p.Protocol,
				Status:     resp.StatusCode,
				LatencyMs:  time.Since(start).Milliseconds(),
				ProbeSteps: steps,
				Message:    msg,
			}
		}

		if resp.StatusCode >= 200 && resp.StatusCode < 300 && readErr == nil {
			models := ParseModelsListResponse(bodyBytes)
			steps = append(steps, ModelProbeStep{URL: candidateURL, Status: resp.StatusCode, OK: true})
			return FetchModelsResult{
				OK:         true,
				Track:      p.Track,
				Protocol:   p.Protocol,
				Status:     resp.StatusCode,
				LatencyMs:  time.Since(start).Milliseconds(),
				Models:     models,
				ProbeSteps: steps,
				Message:    fmt.Sprintf("Fetched %d models (HTTP %d)", len(models), resp.StatusCode),
			}
		}

		msg := fmt.Sprintf("HTTP %d", resp.StatusCode)
		if resp.StatusCode == http.StatusNotFound || resp.StatusCode == http.StatusMethodNotAllowed {
			lastMsg = fmt.Sprintf("Endpoint reachable (%s returned %d on %s)", p.BaseURL, resp.StatusCode, candidateURL)
		} else {
			lastMsg = RedactSecretFromMessage(strings.TrimSpace(string(bodyBytes)), p.APIKey)
			if len(lastMsg) > 160 {
				lastMsg = lastMsg[:160]
			}
			if lastMsg == "" {
				lastMsg = msg
			}
		}
		steps = append(steps, ModelProbeStep{URL: candidateURL, Status: resp.StatusCode, OK: false, Error: msg})

		// Continue probing next candidate on 404/405/5xx
		if resp.StatusCode != http.StatusNotFound && resp.StatusCode != http.StatusMethodNotAllowed {
			break
		}
	}

	if lastMsg == "" {
		lastMsg = errors.New("all model discovery candidates failed").Error()
	}
	return FetchModelsResult{
		OK:         false,
		Track:      p.Track,
		Protocol:   p.Protocol,
		Status:     lastStatus,
		LatencyMs:  time.Since(start).Milliseconds(),
		ProbeSteps: steps,
		Message:    lastMsg,
	}
}

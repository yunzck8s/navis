package gateway

import (
	"encoding/json"
	"strings"
)

type usageMetrics struct {
	Model               string
	InputTokens         int64
	OutputTokens        int64
	CacheReadTokens     int64
	CacheCreationTokens int64
	modelSeen           bool
}

// TotalInputTokens returns total billed input tokens, folding Anthropic
// cache_creation_input_tokens into InputTokens without double-counting across
// message_start and message_delta SSE events.
func (u usageMetrics) TotalInputTokens() int64 {
	return u.InputTokens + u.CacheCreationTokens
}

type tokenUsagePayload struct {
	InputTokens              int64 `json:"input_tokens"`
	OutputTokens             int64 `json:"output_tokens"`
	CacheReadInputTokens     int64 `json:"cache_read_input_tokens"`
	CacheCreationInputTokens int64 `json:"cache_creation_input_tokens"`
	PromptTokens             int64 `json:"prompt_tokens"`
	CompletionTokens         int64 `json:"completion_tokens"`
	PromptCacheHitTokens     int64 `json:"prompt_cache_hit_tokens"`
	InputTokensDetails       *struct {
		CachedTokens int64 `json:"cached_tokens"`
	} `json:"input_tokens_details"`
	PromptTokensDetails *struct {
		CachedTokens int64 `json:"cached_tokens"`
	} `json:"prompt_tokens_details"`
}

type googleUsageMetadata struct {
	PromptTokenCount        int64 `json:"promptTokenCount"`
	CandidatesTokenCount    int64 `json:"candidatesTokenCount"`
	ThoughtsTokenCount      int64 `json:"thoughtsTokenCount"`
	CachedContentTokenCount int64 `json:"cachedContentTokenCount"`
}

func applyUsagePayload(u *usageMetrics, p *tokenUsagePayload) {
	if p == nil {
		return
	}
	if p.InputTokens > 0 {
		u.InputTokens = p.InputTokens
	} else if p.PromptTokens > 0 {
		u.InputTokens = p.PromptTokens
	}
	if p.OutputTokens > 0 {
		u.OutputTokens = p.OutputTokens
	} else if p.CompletionTokens > 0 {
		u.OutputTokens = p.CompletionTokens
	}
	if p.CacheCreationInputTokens > 0 {
		u.CacheCreationTokens = p.CacheCreationInputTokens
	}
	switch {
	case p.CacheReadInputTokens > 0:
		u.CacheReadTokens = p.CacheReadInputTokens
	case p.InputTokensDetails != nil && p.InputTokensDetails.CachedTokens > 0:
		u.CacheReadTokens = p.InputTokensDetails.CachedTokens
	case p.PromptTokensDetails != nil && p.PromptTokensDetails.CachedTokens > 0:
		u.CacheReadTokens = p.PromptTokensDetails.CachedTokens
	case p.PromptCacheHitTokens > 0:
		u.CacheReadTokens = p.PromptCacheHitTokens
	}
}

func applyGoogleUsageMetadata(u *usageMetrics, um *googleUsageMetadata) {
	if um == nil {
		return
	}
	if um.PromptTokenCount > 0 {
		u.InputTokens = um.PromptTokenCount
	}
	if out := um.CandidatesTokenCount + um.ThoughtsTokenCount; out > 0 {
		u.OutputTokens = out
	}
	if um.CachedContentTokenCount > 0 {
		u.CacheReadTokens = um.CachedContentTokenCount
	}
}

// shouldInspectSSEUsage performs a zero-allocation substring pre-filter so
// high-frequency text/reasoning delta chunks skip JSON unmarshaling entirely.
func shouldInspectSSEUsage(payload string, modelSeen bool) bool {
	if strings.Contains(payload, `"usage`) &&
		(strings.Contains(payload, "tokens") || strings.Contains(payload, "TokenCount")) {
		return true
	}
	if !modelSeen && (strings.Contains(payload, `"model"`) || strings.Contains(payload, `"modelVersion"`)) {
		return true
	}
	return false
}

// extractUsageFromJSON parses token usage across Anthropic, OpenAI Responses,
// OpenAI Chat Completions, and Google Gemini non-streaming JSON responses.
func extractUsageFromJSON(raw []byte, fallbackModel string) usageMetrics {
	u := usageMetrics{Model: fallbackModel}
	var m struct {
		Model         string             `json:"model"`
		ModelVersion  string             `json:"modelVersion"`
		Usage         *tokenUsagePayload `json:"usage"`
		UsageMetadata *googleUsageMetadata `json:"usageMetadata"`
		Response      *struct {
			Model string             `json:"model"`
			Usage *tokenUsagePayload `json:"usage"`
		} `json:"response"`
	}
	if json.Unmarshal(raw, &m) != nil {
		return u
	}
	if m.Model != "" {
		u.Model = m.Model
		u.modelSeen = true
	} else if m.ModelVersion != "" {
		u.Model = m.ModelVersion
		u.modelSeen = true
	}
	applyUsagePayload(&u, m.Usage)
	applyGoogleUsageMetadata(&u, m.UsageMetadata)
	if m.Response != nil {
		if m.Response.Model != "" {
			u.Model = m.Response.Model
			u.modelSeen = true
		}
		applyUsagePayload(&u, m.Response.Usage)
	}
	return u
}

// extractUsageFromSSELine incrementally captures model and token usage from
// native SSE data payloads across all four supported protocols.
func extractUsageFromSSELine(data string, u *usageMetrics) {
	if !shouldInspectSSEUsage(data, u.modelSeen) {
		return
	}
	var ev struct {
		Type         string `json:"type"`
		Model        string `json:"model"`
		ModelVersion string `json:"modelVersion"`
		Message      *struct {
			Model string             `json:"model"`
			Usage *tokenUsagePayload `json:"usage"`
		} `json:"message"`
		Response *struct {
			Model string             `json:"model"`
			Usage *tokenUsagePayload `json:"usage"`
		} `json:"response"`
		Usage         *tokenUsagePayload   `json:"usage"`
		UsageMetadata *googleUsageMetadata `json:"usageMetadata"`
	}
	if json.Unmarshal([]byte(data), &ev) != nil {
		return
	}
	if ev.Model != "" {
		u.Model = ev.Model
		u.modelSeen = true
	} else if ev.ModelVersion != "" {
		u.Model = ev.ModelVersion
		u.modelSeen = true
	}
	if ev.Message != nil {
		if ev.Message.Model != "" {
			u.Model = ev.Message.Model
			u.modelSeen = true
		}
		applyUsagePayload(u, ev.Message.Usage)
	}
	if ev.Response != nil {
		if ev.Response.Model != "" {
			u.Model = ev.Response.Model
			u.modelSeen = true
		}
		applyUsagePayload(u, ev.Response.Usage)
	}
	applyUsagePayload(u, ev.Usage)
	applyGoogleUsageMetadata(u, ev.UsageMetadata)
}

// extractGoogleModelFromPath parses the model ID from Google Gemini paths such
// as /v1beta/models/gemini-2.5-pro:streamGenerateContent.
func extractGoogleModelFromPath(restPath string) string {
	idx := strings.Index(restPath, "/models/")
	if idx < 0 {
		return ""
	}
	tail := restPath[idx+len("/models/"):]
	if slash := strings.IndexByte(tail, '/'); slash >= 0 {
		tail = tail[:slash]
	}
	if colon := strings.IndexByte(tail, ':'); colon >= 0 {
		tail = tail[:colon]
	}
	return strings.TrimSpace(tail)
}

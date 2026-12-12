package bindings

import "github.com/yunzck8s/navis/internal/llmproxy"

// ModelService exposes safe Model Profile summaries and configuration to the
// frontend (Phase 0 in-memory; OS keychain persistence lands in #20).
type ModelService struct {
	Gateway *llmproxy.Gateway
}

// ListProfiles returns configured profiles without raw API keys.
func (s *ModelService) ListProfiles() []llmproxy.ProfileSummary {
	return s.Gateway.ListProfiles()
}

// ConfigureProfile updates a profile's endpoint, API key (when non-empty), and
// model ID in memory, returning the refreshed summaries.
func (s *ModelService) ConfigureProfile(id, baseURL, apiKey, model string) []llmproxy.ProfileSummary {
	s.Gateway.Configure(id, baseURL, apiKey, model)
	return s.Gateway.ListProfiles()
}

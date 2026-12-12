// Package llmproxy is Navis' local LLM routing gateway. It injects real
// upstream credentials in memory on localhost so child harness processes never
// see raw API keys and never modify global ~/.claude or ~/.codex configs.
// It is UI-agnostic and must never import Wails.
package llmproxy

// Auth header modes supported by upstream endpoints.
const (
	AuthBearer  = "bearer"
	AuthXAPIKey = "x-api-key"
)

// Profile describes a model provider route. APIKey is excluded from JSON so it
// never leaks to bindings, logs, or frontend state.
type Profile struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	BaseURL    string `json:"baseUrl"`
	Model      string `json:"model"`
	AuthHeader string `json:"authHeader"`
	APIKey     string `json:"-"`
}

// ProfileSummary is the safe public view of a Profile.
type ProfileSummary struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	BaseURL    string `json:"baseUrl"`
	Model      string `json:"model"`
	AuthHeader string `json:"authHeader"`
	HasAPIKey  bool   `json:"hasApiKey"`
}

// DefaultPresets returns the built-in Anthropic-compatible presets for Phase 0.
func DefaultPresets() []Profile {
	return []Profile{
		{
			ID:         "deepseek",
			Name:       "DeepSeek",
			BaseURL:    "https://api.deepseek.com/anthropic",
			Model:      "deepseek-chat",
			AuthHeader: AuthBearer,
		},
		{
			ID:         "kimi",
			Name:       "Kimi (Moonshot)",
			BaseURL:    "https://api.moonshot.cn/anthropic",
			Model:      "kimi-k2-thinking",
			AuthHeader: AuthBearer,
		},
		{
			ID:         "zhipu",
			Name:       "智谱 GLM",
			BaseURL:    "https://open.bigmodel.cn/api/anthropic",
			Model:      "glm-4.5",
			AuthHeader: AuthBearer,
		},
		{
			ID:         "anthropic",
			Name:       "Claude 官方",
			BaseURL:    "https://api.anthropic.com",
			Model:      "",
			AuthHeader: AuthXAPIKey,
		},
	}
}

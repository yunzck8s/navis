// Package gateway implements Navis' Four-Protocol Native LLM Gateway.
//
// Design note on github.com/maximhq/bifrost/core evaluation:
//   - bifrost/core@v1.20.0 (and recent v1.15.x releases) declare `go 1.27.4` /
//     `go 1.27.3` in their go.mod, which is incompatible with this workspace's
//     Go 1.26.0 toolchain, and pull in heavy C/asm-sensitive dependencies
//     (bytedance/sonic, AWS/Azure/GCP SDKs, fasthttp).
//   - This package therefore provides a zero-CGo, pure-Go production gateway
//     implementing native passthrough across all four Vercel AI SDK v6
//     protocols (Anthropic /v1/messages, OpenAI /v1/responses, OpenAI
//     /v1/chat/completions, and Google Gemini /v1beta/models/*), same-protocol
//     fallback chains, 256-bit ephemeral Lease Tokens, and SQLite token/cost
//     accounting.
package gateway

import (
	"strings"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

// DefaultProfiles returns the built-in Dual-Track (API Key / External Gateway)
// model presets routed through the local gateway using ephemeral 256-bit Lease
// Tokens so real provider credentials never reach the Agent Worker or Micro-VM.
func DefaultProfiles() []store.ModelProfile {
	return []store.ModelProfile{
		// --- Track 1: API Keys & Coding Plans ---
		{
			ID:         "anthropic-api",
			Name:       "Anthropic API (incl. Max Monthly Credits)",
			Track:      store.TrackAPIKey,
			Provider:   "anthropic",
			Protocol:   store.ProtocolAnthropic,
			BaseURL:    "https://api.anthropic.com",
			Model:      "claude-sonnet-4-20250514",
			AuthHeader: store.AuthXAPIKey,
			Enabled:    true,
		},
		{
			ID:         "openai-api",
			Name:       "OpenAI API",
			Track:      store.TrackAPIKey,
			Provider:   "openai",
			Protocol:   store.ProtocolOpenAIResponses,
			BaseURL:    "https://api.openai.com/v1",
			Model:      "gpt-5.4",
			AuthHeader: store.AuthBearer,
			Enabled:    true,
		},
		{
			ID:         "google-gemini",
			Name:       "Google Gemini",
			Track:      store.TrackAPIKey,
			Provider:   "google",
			Protocol:   store.ProtocolGoogle,
			BaseURL:    "https://generativelanguage.googleapis.com/v1beta",
			Model:      "gemini-2.5-pro",
			AuthHeader: store.AuthXGoogAPIKey,
			Enabled:    true,
		},
		{
			ID:         "deepseek",
			Name:       "DeepSeek",
			Track:      store.TrackCodingPlan,
			Provider:   "deepseek",
			Protocol:   store.ProtocolAnthropic,
			BaseURL:    "https://api.deepseek.com/anthropic",
			Model:      "deepseek-chat",
			AuthHeader: store.AuthBearer,
			Enabled:    true,
		},
		{
			ID:         "kimi",
			Name:       "Kimi (Moonshot)",
			Track:      store.TrackCodingPlan,
			Provider:   "kimi",
			Protocol:   store.ProtocolAnthropic,
			BaseURL:    "https://api.moonshot.cn/anthropic",
			Model:      "kimi-k2.5",
			AuthHeader: store.AuthBearer,
			Enabled:    true,
		},
		{
			ID:         "zhipu-glm",
			Name:       "Zhipu GLM / Z.ai Coding Plan",
			Track:      store.TrackCodingPlan,
			Provider:   "zhipu",
			Protocol:   store.ProtocolAnthropic,
			BaseURL:    "https://open.bigmodel.cn/api/anthropic",
			Model:      "glm-4.7",
			AuthHeader: store.AuthBearer,
			Enabled:    true,
		},
		{
			ID:         "qwen",
			Name:       "Qwen (DashScope Coding Plan)",
			Track:      store.TrackCodingPlan,
			Provider:   "qwen",
			Protocol:   store.ProtocolAnthropic,
			BaseURL:    "https://dashscope.aliyuncs.com/apps/anthropic",
			Model:      "qwen3-coder-plus",
			AuthHeader: store.AuthBearer,
			Enabled:    true,
		},
		{
			ID:         "minimax",
			Name:       "MiniMax",
			Track:      store.TrackCodingPlan,
			Provider:   "minimax",
			Protocol:   store.ProtocolAnthropic,
			BaseURL:    "https://api.minimaxi.com/anthropic",
			Model:      "MiniMax-M2.5",
			AuthHeader: store.AuthBearer,
			Enabled:    true,
		},
		{
			ID:         "openrouter",
			Name:       "OpenRouter",
			Track:      store.TrackAPIKey,
			Provider:   "openrouter",
			Protocol:   store.ProtocolOpenAIChat,
			BaseURL:    "https://openrouter.ai/api/v1",
			Model:      "anthropic/claude-sonnet-4",
			AuthHeader: store.AuthBearer,
			Enabled:    true,
		},
		{
			ID:         "ollama-local",
			Name:       "Ollama / vLLM Local",
			Track:      store.TrackAPIKey,
			Provider:   "ollama",
			Protocol:   store.ProtocolOpenAIChat,
			BaseURL:    "http://127.0.0.1:11434/v1",
			Model:      "qwen2.5-coder:32b",
			AuthHeader: store.AuthNone,
			Enabled:    true,
		},

		// --- Track 3: External Gateway Slot ---
		{
			ID:         "external-gateway",
			Name:       "External Gateway (CLIProxyAPI / LiteLLM / New API / CC Switch)",
			Track:      store.TrackExternalGateway,
			Provider:   "custom",
			Protocol:   store.ProtocolAnthropic,
			BaseURL:    "http://127.0.0.1:8317",
			Model:      "",
			AuthHeader: store.AuthBearer,
			Enabled:    true,
			Metadata: map[string]string{
				"compatibleWith": "CLIProxyAPI, LiteLLM, New API, CC Switch",
			},
		},
	}
}

type modelPrice struct {
	inputPerM  float64 // USD per 1M input tokens
	outputPerM float64 // USD per 1M output tokens
	cachePerM  float64 // USD per 1M cache-read tokens
}

// EstimateCostUSD returns a best-effort USD cost estimate for token accounting.
func EstimateCostUSD(provider, model string, inputTokens, outputTokens, cacheReadTokens int64) float64 {
	m := strings.ToLower(model)
	p := strings.ToLower(provider)
	if p == "ollama" || strings.Contains(m, "local") {
		return 0
	}

	price := modelPrice{inputPerM: 3.0, outputPerM: 15.0, cachePerM: 0.30}
	switch {
	case strings.Contains(m, "opus"):
		price = modelPrice{inputPerM: 15.0, outputPerM: 75.0, cachePerM: 1.50}
	case strings.Contains(m, "haiku"):
		price = modelPrice{inputPerM: 0.80, outputPerM: 4.0, cachePerM: 0.08}
	case strings.Contains(m, "sonnet") || strings.Contains(m, "claude"):
		price = modelPrice{inputPerM: 3.0, outputPerM: 15.0, cachePerM: 0.30}
	case strings.Contains(m, "gpt-5") || strings.Contains(m, "o3") || strings.Contains(m, "codex"):
		price = modelPrice{inputPerM: 2.50, outputPerM: 10.0, cachePerM: 0.25}
	case strings.Contains(m, "gpt-4o-mini"):
		price = modelPrice{inputPerM: 0.15, outputPerM: 0.60, cachePerM: 0.075}
	case strings.Contains(m, "gemini") && strings.Contains(m, "flash"):
		price = modelPrice{inputPerM: 0.30, outputPerM: 2.50, cachePerM: 0.03}
	case strings.Contains(m, "gemini"):
		price = modelPrice{inputPerM: 1.25, outputPerM: 10.0, cachePerM: 0.125}
	case strings.Contains(m, "deepseek"):
		price = modelPrice{inputPerM: 0.27, outputPerM: 1.10, cachePerM: 0.07}
	case strings.Contains(m, "kimi") || strings.Contains(m, "moonshot"):
		price = modelPrice{inputPerM: 0.60, outputPerM: 2.50, cachePerM: 0.15}
	case strings.Contains(m, "glm"):
		price = modelPrice{inputPerM: 0.50, outputPerM: 2.00, cachePerM: 0.10}
	case strings.Contains(m, "qwen"):
		price = modelPrice{inputPerM: 0.40, outputPerM: 1.60, cachePerM: 0.10}
	case strings.Contains(m, "minimax"):
		price = modelPrice{inputPerM: 0.40, outputPerM: 1.60, cachePerM: 0.10}
	}

	return (float64(inputTokens)*price.inputPerM +
		float64(outputTokens)*price.outputPerM +
		float64(cacheReadTokens)*price.cachePerM) / 1_000_000.0
}

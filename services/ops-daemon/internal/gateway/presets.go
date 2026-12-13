// Package gateway implements Navis' Three-Track Model & Subscription Gateway.
//
// Design note on github.com/maximhq/bifrost/core evaluation:
//   - bifrost/core@v1.20.0 (and recent v1.15.x releases) declare `go 1.27.4` /
//     `go 1.27.3` in their go.mod, which is incompatible with this workspace's
//     Go 1.26.0 toolchain, and pull in heavy C/asm-sensitive dependencies
//     (bytedance/sonic, AWS/Azure/GCP SDKs, fasthttp).
//   - This package therefore provides a zero-CGo, pure-Go production gateway
//     implementing the exact multi-protocol surface: native Anthropic
//     /v1/messages passthrough, OpenAI /v1/responses & /v1/chat/completions
//     passthrough + bidirectional JSON/SSE translation shim, automatic fallback
//     chains, 256-bit ephemeral Lease Tokens, and SQLite token/cost accounting.
package gateway

import (
	"strings"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

// DefaultProfiles returns the built-in Three-Track model and subscription presets.
//
// Track 1 (subscription): Official CLI native login passthrough metadata only.
// Navis NEVER reads, scrapes, or extracts Anthropic or OpenAI OAuth tokens.
// Track 2 (api-key / coding-plan): Major API & coding plan providers routed
// through the local gateway using ephemeral 256-bit Lease Tokens.
// Track 3 (external-gateway): Custom user-hosted gateway slot (CLIProxyAPI,
// LiteLLM, New API, CC Switch).
func DefaultProfiles() []store.ModelProfile {
	return []store.ModelProfile{
		// --- Track 1: Official Subscriptions (native CLI passthrough only) ---
		{
			ID:         "claude-subscription",
			Name:       "Claude Subscription (Official CLI /login)",
			Track:      store.TrackSubscription,
			Provider:   "anthropic",
			Protocol:   store.ProtocolNativeCLI,
			BaseURL:    "",
			Model:      "claude-sonnet-4-20250514",
			AuthHeader: store.AuthNone,
			Enabled:    true,
			IsDefault:  true,
			Metadata: map[string]string{
				"cli":         "claude",
				"authMode":    "official-cli-login",
				"oauthScrape": "forbidden",
				"note":        "Uses official `claude` CLI `/login` session directly; Navis never reads or stores OAuth tokens.",
			},
		},
		{
			ID:         "chatgpt-codex-subscription",
			Name:       "ChatGPT / Codex Subscription (Official app-server)",
			Track:      store.TrackSubscription,
			Provider:   "openai",
			Protocol:   store.ProtocolNativeCLI,
			BaseURL:    "",
			Model:      "gpt-5-codex",
			AuthHeader: store.AuthNone,
			Enabled:    true,
			Metadata: map[string]string{
				"cli":         "codex",
				"authMode":    "official-app-server",
				"oauthScrape": "forbidden",
				"note":        "Uses official `codex app-server` ChatGPT login directly.",
			},
		},

		// --- Track 2: API Keys & Coding Plans ---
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
			Model:      "gpt-5-codex",
			AuthHeader: store.AuthBearer,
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
			Model:      "kimi-k2-thinking",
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
			Model:      "glm-4.5",
			AuthHeader: store.AuthBearer,
			Enabled:    true,
		},
		{
			ID:         "qwen",
			Name:       "Qwen (DashScope Coding Plan)",
			Track:      store.TrackCodingPlan,
			Provider:   "qwen",
			Protocol:   store.ProtocolOpenAIChat,
			BaseURL:    "https://dashscope.aliyuncs.com/compatible-mode/v1",
			Model:      "qwen3-coder-plus",
			AuthHeader: store.AuthBearer,
			Enabled:    true,
		},
		{
			ID:         "minimax",
			Name:       "MiniMax",
			Track:      store.TrackCodingPlan,
			Provider:   "minimax",
			Protocol:   store.ProtocolOpenAIChat,
			BaseURL:    "https://api.minimax.chat/v1",
			Model:      "MiniMax-M1",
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

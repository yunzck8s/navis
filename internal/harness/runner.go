package harness

import (
	"context"
	"errors"
	"fmt"

	"github.com/yunzck8s/navis/internal/llmproxy"
)

// Runner dispatches a turn to the selected harness adapter, optionally
// routing through the local llmproxy gateway for a chosen Model Profile.
type Runner struct {
	MCP           MCPEndpoint
	Proxy         *llmproxy.Gateway
	ProxyBaseAddr string
}

// Run executes one turn on the named harness ("claude" or "codex").
func (r *Runner) Run(ctx context.Context, name, profileID, prompt string, emit func(Event)) error {
	switch name {
	case "claude", "":
		var env []string
		if profileID != "" {
			if r.Proxy == nil {
				return errors.New("llmproxy gateway is not configured")
			}
			lease, err := r.Proxy.IssueLease(profileID)
			if err != nil {
				return err
			}
			defer lease.Revoke()
			env = llmproxy.ClaudeEnv(r.ProxyBaseAddr, lease)
		}
		return (&Claude{MCP: r.MCP, Env: env}).Run(ctx, prompt, emit)
	case "codex":
		if profileID != "" {
			return errors.New("Phase 0 暂仅支持通过 llmproxy 路由 Claude Code，Codex 多模型路由将在 Phase 2 接入")
		}
		return (&Codex{MCP: r.MCP}).Run(ctx, prompt, emit)
	default:
		return fmt.Errorf("unknown harness %q", name)
	}
}

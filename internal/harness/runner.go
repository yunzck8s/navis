package harness

import (
	"context"
	"fmt"
)

// Runner dispatches a turn to the selected harness adapter.
type Runner struct {
	MCP MCPEndpoint
}

// Run executes one turn on the named harness ("claude").
func (r *Runner) Run(ctx context.Context, name, prompt string, emit func(Event)) error {
	switch name {
	case "claude", "":
		return (&Claude{MCP: r.MCP}).Run(ctx, prompt, emit)
	default:
		return fmt.Errorf("unknown harness %q", name)
	}
}

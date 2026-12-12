package harness

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
)

// ErrClaudeNotFound means the `claude` CLI is not on PATH.
var ErrClaudeNotFound = errors.New("未检测到 Claude Code CLI（claude）。请先安装：npm install -g @anthropic-ai/claude-code")

// Claude runs one Claude Code turn in print mode with Navis' MCP server
// injected for this session only (never touching ~/.claude/settings.json).
type Claude struct {
	MCP MCPEndpoint
	// Env is appended to the inherited environment (e.g. llmproxy routing in #7).
	Env []string
}

// Run streams the session's events to emit until the turn finishes.
func (c *Claude) Run(ctx context.Context, prompt string, emit func(Event)) error {
	bin, err := exec.LookPath("claude")
	if err != nil {
		return ErrClaudeNotFound
	}

	// Session-scoped MCP config file (0600, deleted afterwards). Passing the
	// JSON inline breaks on Windows .cmd argument quoting.
	cfg, err := writeTemp("navis-mcp-*.json", claudeMCPConfig(c.MCP))
	if err != nil {
		return err
	}
	defer os.Remove(cfg)

	cmd := exec.CommandContext(ctx, bin,
		"-p",
		"--output-format", "stream-json",
		"--verbose",
		"--include-partial-messages",
		"--no-session-persistence",
		"--mcp-config", cfg,
		"--strict-mcp-config",
		// No built-in tools (Bash, Edit, …): the agent acts only through Navis
		// MCP tools, where the HITL policy gate lives.
		"--tools", "",
		"--allowedTools", "mcp__navis__*",
	)
	cmd.Stdin = strings.NewReader(prompt) // prompt via stdin avoids shell quoting
	// Load the handful of Navis tools upfront instead of behind ToolSearch.
	cmd.Env = mergeEnv(os.Environ(), append([]string{"ENABLE_TOOL_SEARCH=false"}, c.Env...))
	return runJSONLines(cmd, func(line []byte, st *lineState) {
		for _, ev := range claudeEvents(line, st) {
			ev.Harness = "claude"
			emit(ev)
		}
	})
}

func claudeMCPConfig(m MCPEndpoint) []byte {
	b, _ := json.Marshal(map[string]any{"mcpServers": map[string]any{
		"navis": map[string]any{
			"type":    "http",
			"url":     m.URL,
			"headers": map[string]string{"Authorization": "Bearer " + m.Token},
		},
	}})
	return b
}

// lineState carries parser state across stream lines.
type lineState struct {
	sawDelta bool // current assistant message already streamed text deltas
	stderr   strings.Builder
}

// claudeEvents maps one `claude -p --output-format stream-json` line to events.
func claudeEvents(line []byte, st *lineState) []Event {
	var m struct {
		Type      string `json:"type"`
		Subtype   string `json:"subtype"`
		SessionID string `json:"session_id"`
		Model     string `json:"model"`
		MCP       []struct {
			Name   string `json:"name"`
			Status string `json:"status"`
		} `json:"mcp_servers"`
		Event struct {
			Type  string `json:"type"`
			Delta struct {
				Type     string `json:"type"`
				Text     string `json:"text"`
				Thinking string `json:"thinking"`
			} `json:"delta"`
		} `json:"event"`
		Message struct {
			Content []struct {
				Type      string          `json:"type"`
				Text      string          `json:"text"`
				Thinking  string          `json:"thinking"`
				ID        string          `json:"id"`
				Name      string          `json:"name"`
				Input     json.RawMessage `json:"input"`
				ToolUseID string          `json:"tool_use_id"`
				Content   json.RawMessage `json:"content"`
				IsError   bool            `json:"is_error"`
			} `json:"content"`
		} `json:"message"`
		Result     string  `json:"result"`
		IsError    bool    `json:"is_error"`
		DurationMs int64   `json:"duration_ms"`
		CostUSD    float64 `json:"total_cost_usd"`
	}
	if err := json.Unmarshal(line, &m); err != nil {
		return nil
	}
	switch m.Type {
	case "system":
		if m.Subtype != "init" {
			return nil
		}
		status := "absent"
		for _, s := range m.MCP {
			if s.Name == "navis" {
				status = s.Status
			}
		}
		return []Event{{Kind: KindSession, Model: m.Model, SessionID: m.SessionID, MCPStatus: status}}
	case "stream_event":
		switch m.Event.Type {
		case "message_start":
			st.sawDelta = false
		case "content_block_delta":
			switch m.Event.Delta.Type {
			case "text_delta":
				st.sawDelta = true
				return []Event{{Kind: KindTextDelta, Text: m.Event.Delta.Text}}
			}
		}
		return nil
	case "assistant":
		var out []Event
		for _, c := range m.Message.Content {
			switch c.Type {
			case "text":
				if !st.sawDelta {
					out = append(out, Event{Kind: KindText, Text: c.Text})
				}
			case "thinking":
				out = append(out, Event{Kind: KindThinking, Text: c.Thinking})
			case "tool_use":
				out = append(out, Event{Kind: KindToolCall, ToolID: c.ID, Tool: c.Name, Input: c.Input})
			}
		}
		return out
	case "user":
		var out []Event
		for _, c := range m.Message.Content {
			if c.Type == "tool_result" {
				out = append(out, Event{Kind: KindToolResult, ToolID: c.ToolUseID, Output: flattenContent(c.Content), IsError: c.IsError})
			}
		}
		return out
	case "result":
		return []Event{{Kind: KindDone, Text: m.Result, IsError: m.IsError, DurationMs: m.DurationMs, CostUSD: m.CostUSD}}
	}
	return nil
}

// flattenContent turns a tool_result content (string or [{type:text,text}]) into text.
func flattenContent(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	var parts []struct {
		Text string `json:"text"`
	}
	if json.Unmarshal(raw, &parts) == nil {
		texts := make([]string, 0, len(parts))
		for _, p := range parts {
			texts = append(texts, p.Text)
		}
		return strings.Join(texts, "\n")
	}
	return string(raw)
}

// runJSONLines starts cmd, feeds each stdout line to handle, and reports
// stderr when the process fails.
func runJSONLines(cmd *exec.Cmd, handle func([]byte, *lineState)) error {
	prepareCmd(cmd)
	st := &lineState{}
	cmd.Stderr = &st.stderr
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 1<<20), 16<<20)
	for sc.Scan() {
		handle(sc.Bytes(), st)
	}
	if err := cmd.Wait(); err != nil {
		if msg := strings.TrimSpace(st.stderr.String()); msg != "" {
			return fmt.Errorf("%w: %s", err, msg)
		}
		return err
	}
	return nil
}

// writeTemp writes data to a new temp file (os.CreateTemp uses mode 0600).
func writeTemp(pattern string, data []byte) (string, error) {
	f, err := os.CreateTemp("", pattern)
	if err != nil {
		return "", err
	}
	defer f.Close()
	if _, err := f.Write(data); err != nil {
		os.Remove(f.Name())
		return "", err
	}
	return f.Name(), nil
}

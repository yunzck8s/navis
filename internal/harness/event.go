// Package harness hosts external AI agent CLIs (Claude Code, Codex) and
// normalises their streams into one Event model. It never implements an
// agent loop itself and must never import Wails.
package harness

import "encoding/json"

// Event kinds shared by every harness adapter.
const (
	KindSession    = "session"     // Model, SessionID, MCPStatus
	KindTextDelta  = "text_delta"  // Text (incremental)
	KindText       = "text"        // Text (complete block, when no deltas were streamed)
	KindThinking   = "thinking"    // Text
	KindToolCall   = "tool_call"   // ToolID, Tool, Input
	KindToolResult = "tool_result" // ToolID, Output, IsError
	KindDone       = "done"        // Text (final result), DurationMs, CostUSD, IsError
	KindError      = "error"       // Text
)

// Event is one normalised step of a harness session.
type Event struct {
	Kind       string          `json:"kind"`
	Harness    string          `json:"harness,omitempty"`
	Text       string          `json:"text,omitempty"`
	Model      string          `json:"model,omitempty"`
	SessionID  string          `json:"sessionId,omitempty"`
	MCPStatus  string          `json:"mcpStatus,omitempty"`
	ToolID     string          `json:"toolId,omitempty"`
	Tool       string          `json:"tool,omitempty"`
	Input      json.RawMessage `json:"input,omitempty"`
	Output     string          `json:"output,omitempty"`
	IsError    bool            `json:"isError,omitempty"`
	DurationMs int64           `json:"durationMs,omitempty"`
	CostUSD    float64         `json:"costUsd,omitempty"`
}

// MCPEndpoint is the Navis MCP server a harness session should connect to.
type MCPEndpoint struct {
	URL   string
	Token string
}

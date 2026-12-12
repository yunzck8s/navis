package harness

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
)

// ErrCodexNotFound means neither `codex` on PATH nor the Codex desktop bundled
// binary was found.
var ErrCodexNotFound = errors.New("未检测到 OpenAI Codex CLI（codex）。请先安装：npm install -g @openai/codex")

// Codex runs one turn via `codex app-server --stdio` with Navis' MCP server
// injected via session-only `-c` overrides (never touching ~/.codex/config.toml).
type Codex struct {
	MCP             MCPEndpoint
	Env             []string
	ConfigOverrides []string
	Model           string
	Binary          string
}

// FindCodex locates the codex binary on PATH or in the Codex Desktop bundle.
func FindCodex(explicit string) (string, error) {
	candidates := []string{explicit, os.Getenv("NAVIS_CODEX_BIN")}
	for _, p := range candidates {
		if isFile(p) {
			return p, nil
		}
	}
	if p, err := exec.LookPath("codex"); err == nil {
		return p, nil
	}
	home, _ := os.UserHomeDir()
	var bundled string
	switch runtime.GOOS {
	case "windows":
		if home != "" {
			bundled = filepath.Join(home, ".codex", "plugins", ".plugin-appserver", "codex.exe")
		}
	case "darwin":
		bundled = "/Applications/Codex.app/Contents/Resources/codex"
	}
	if isFile(bundled) {
		return bundled, nil
	}
	return "", ErrCodexNotFound
}

func isFile(p string) bool {
	if p == "" {
		return false
	}
	st, err := os.Stat(p)
	return err == nil && !st.IsDir()
}

// Run starts `codex app-server --stdio`, runs a single ephemeral thread/turn,
// and forwards normalised events to emit until turn/completed.
func (c *Codex) Run(ctx context.Context, prompt string, emit func(Event)) error {
	bin, err := FindCodex(c.Binary)
	if err != nil {
		return err
	}

	args := []string{
		"app-server", "--stdio",
		"-c", fmt.Sprintf("mcp_servers.navis.url=%s", strconv.Quote(c.MCP.URL)),
		"-c", `mcp_servers.navis.bearer_token_env_var="NAVIS_MCP_TOKEN"`,
	}
	for _, ov := range c.ConfigOverrides {
		args = append(args, "-c", ov)
	}

	cmd := exec.CommandContext(ctx, bin, args...)
	cmd.Env = mergeEnv(os.Environ(), append([]string{"NAVIS_MCP_TOKEN=" + c.MCP.Token}, c.Env...))
	prepareCmd(cmd)

	var stderr strings.Builder
	cmd.Stderr = &stderr
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}

	lines := make(chan []byte, 64)
	scanErr := make(chan error, 1)
	go func() {
		defer close(lines)
		sc := bufio.NewScanner(stdout)
		sc.Buffer(make([]byte, 1<<20), 16<<20)
		for sc.Scan() {
			b := append([]byte(nil), sc.Bytes()...)
			lines <- b
		}
		scanErr <- sc.Err()
	}()

	emitCodex := func(ev Event) {
		ev.Harness = "codex"
		emit(ev)
	}

	runErr := c.driveSession(ctx, stdin, lines, prompt, emitCodex)

	_ = stdin.Close()
	if runErr != nil && cmd.Cancel != nil {
		_ = cmd.Cancel()
	}
	waitErr := cmd.Wait()
	if runErr != nil {
		if msg := strings.TrimSpace(stderr.String()); msg != "" && !errors.Is(runErr, context.Canceled) {
			return fmt.Errorf("%w: %s", runErr, msg)
		}
		return runErr
	}
	if err := <-scanErr; err != nil && !errors.Is(err, io.EOF) {
		return err
	}
	// app-server exits cleanly once stdin closes; ignore exit code only if cancelled.
	_ = waitErr
	return nil
}

type rpcEnvelope struct {
	JSONRPC string          `json:"jsonrpc,omitempty"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method,omitempty"`
	Params  json.RawMessage `json:"params,omitempty"`
	Result  json.RawMessage `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

func (c *Codex) driveSession(ctx context.Context, stdin io.Writer, lines <-chan []byte, prompt string, emit func(Event)) error {
	var nextID int64
	st := &codexState{}

	writeMsg := func(v any) error {
		b, err := json.Marshal(v)
		if err != nil {
			return err
		}
		_, err = fmt.Fprintf(stdin, "%s\n", b)
		return err
	}

	handleServerReq := func(env rpcEnvelope) {
		// Decline interactive server-to-client approval requests so the server never stalls.
		if strings.HasSuffix(env.Method, "requestApproval") || strings.HasSuffix(env.Method, "Approval") {
			_ = writeMsg(map[string]any{"jsonrpc": "2.0", "id": env.ID, "result": map[string]string{"decision": "decline"}})
			return
		}
		_ = writeMsg(map[string]any{"jsonrpc": "2.0", "id": env.ID, "error": map[string]any{"code": -32601, "message": "unsupported by Navis Phase 0"}})
	}

	call := func(method string, params any) (json.RawMessage, error) {
		nextID++
		wantID := strconv.FormatInt(nextID, 10)
		if err := writeMsg(map[string]any{"jsonrpc": "2.0", "id": nextID, "method": method, "params": params}); err != nil {
			return nil, err
		}
		for {
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case line, ok := <-lines:
				if !ok {
					return nil, fmt.Errorf("codex app-server closed before responding to %s", method)
				}
				var env rpcEnvelope
				if json.Unmarshal(line, &env) != nil {
					continue
				}
				if len(env.ID) > 0 && env.Method != "" {
					handleServerReq(env)
					continue
				}
				if len(env.ID) > 0 && string(env.ID) == wantID {
					if env.Error != nil {
						return nil, fmt.Errorf("codex %s: %s", method, env.Error.Message)
					}
					return env.Result, nil
				}
				if env.Method != "" {
					for _, ev := range codexNotification(env.Method, env.Params, st) {
						emit(ev)
					}
				}
			}
		}
	}

	if _, err := call("initialize", map[string]any{
		"clientInfo": map[string]string{"name": "navis", "title": "Navis", "version": "0.1.0"},
	}); err != nil {
		return err
	}
	if err := writeMsg(map[string]any{"jsonrpc": "2.0", "method": "initialized"}); err != nil {
		return err
	}

	threadParams := map[string]any{
		"ephemeral":      true,
		"approvalPolicy": "never",
		"sandbox":        "read-only",
	}
	if c.Model != "" {
		threadParams["model"] = c.Model
	}
	threadRaw, err := call("thread/start", threadParams)
	if err != nil {
		return err
	}
	var threadRes struct {
		Model  string `json:"model"`
		Thread struct {
			ID string `json:"id"`
		} `json:"thread"`
	}
	if err := json.Unmarshal(threadRaw, &threadRes); err != nil {
		return err
	}

	mcpStatus := "absent"
	if statusRaw, err := call("mcpServerStatus/list", map[string]any{}); err == nil {
		mcpStatus = parseCodexMCPStatus(statusRaw, "navis")
	}
	emit(Event{Kind: KindSession, SessionID: threadRes.Thread.ID, Model: threadRes.Model, MCPStatus: mcpStatus})

	if _, err := call("turn/start", map[string]any{
		"threadId": threadRes.Thread.ID,
		"input":    []map[string]string{{"type": "text", "text": prompt}},
	}); err != nil {
		return err
	}

	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case line, ok := <-lines:
			if !ok {
				return errors.New("codex app-server exited before turn/completed")
			}
			var env rpcEnvelope
			if json.Unmarshal(line, &env) != nil {
				continue
			}
			if len(env.ID) > 0 && env.Method != "" {
				handleServerReq(env)
				continue
			}
			if env.Method == "" {
				continue
			}
			for _, ev := range codexNotification(env.Method, env.Params, st) {
				emit(ev)
				if ev.Kind == KindDone {
					return nil
				}
			}
		}
	}
}

func parseCodexMCPStatus(raw json.RawMessage, name string) string {
	var res struct {
		Data []struct {
			Name       string          `json:"name"`
			Tools      map[string]any  `json:"tools"`
			ToolsError *string         `json:"toolsError"`
		} `json:"data"`
	}
	if json.Unmarshal(raw, &res) != nil {
		return "unknown"
	}
	for _, s := range res.Data {
		if s.Name != name {
			continue
		}
		if s.ToolsError != nil && *s.ToolsError != "" {
			return "error: " + *s.ToolsError
		}
		if len(s.Tools) > 0 {
			return "connected"
		}
		return "configured"
	}
	return "absent"
}

type codexState struct {
	sawDelta bool
	lastText string
}

type codexThreadItem struct {
	Type      string          `json:"type"`
	ID        string          `json:"id"`
	Text      string          `json:"text"`
	Server    string          `json:"server"`
	Tool      string          `json:"tool"`
	Arguments json.RawMessage `json:"arguments"`
	Status    string          `json:"status"`
	Result    *struct {
		Content json.RawMessage `json:"content"`
	} `json:"result"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
}

// codexNotification maps one app-server JSON-RPC notification into Navis'
// unified Event model.
func codexNotification(method string, params json.RawMessage, st *codexState) []Event {
	switch method {
	case "item/agentMessage/delta":
		var p struct {
			Delta string `json:"delta"`
		}
		if json.Unmarshal(params, &p) == nil && p.Delta != "" {
			st.sawDelta = true
			st.lastText += p.Delta
			return []Event{{Kind: KindTextDelta, Text: p.Delta}}
		}
	case "item/reasoning/summaryTextDelta", "item/reasoning/textDelta":
		var p struct {
			Delta string `json:"delta"`
		}
		if json.Unmarshal(params, &p) == nil && p.Delta != "" {
			return []Event{{Kind: KindThinking, Text: p.Delta}}
		}
	case "item/started":
		var p struct {
			Item codexThreadItem `json:"item"`
		}
		if json.Unmarshal(params, &p) != nil {
			return nil
		}
		switch p.Item.Type {
		case "agentMessage":
			st.sawDelta = false
			st.lastText = ""
		case "mcpToolCall":
			return []Event{{
				Kind:   KindToolCall,
				ToolID: p.Item.ID,
				Tool:   codexToolName(p.Item.Server, p.Item.Tool),
				Input:  p.Item.Arguments,
			}}
		}
	case "item/completed":
		var p struct {
			Item codexThreadItem `json:"item"`
		}
		if json.Unmarshal(params, &p) != nil {
			return nil
		}
		switch p.Item.Type {
		case "mcpToolCall":
			out, isErr := flattenCodexMCP(p.Item)
			return []Event{{Kind: KindToolResult, ToolID: p.Item.ID, Output: out, IsError: isErr}}
		case "agentMessage":
			if p.Item.Text != "" {
				st.lastText = p.Item.Text
				if !st.sawDelta {
					return []Event{{Kind: KindText, Text: p.Item.Text}}
				}
			}
		}
	case "error":
		var p struct {
			WillRetry bool `json:"willRetry"`
			Error     struct {
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal(params, &p) == nil && !p.WillRetry && p.Error.Message != "" {
			return []Event{{Kind: KindError, Text: p.Error.Message}}
		}
	case "turn/completed":
		var p struct {
			Turn struct {
				Status     string `json:"status"`
				DurationMs int64  `json:"durationMs"`
				Error      *struct {
					Message string `json:"message"`
				} `json:"error"`
			} `json:"turn"`
		}
		if json.Unmarshal(params, &p) != nil {
			return nil
		}
		var out []Event
		if p.Turn.Status != "completed" && p.Turn.Error != nil && p.Turn.Error.Message != "" {
			out = append(out, Event{Kind: KindError, Text: p.Turn.Error.Message})
		}
		out = append(out, Event{
			Kind:       KindDone,
			Text:       st.lastText,
			DurationMs: p.Turn.DurationMs,
			IsError:    p.Turn.Status != "completed",
		})
		return out
	}
	return nil
}

func codexToolName(server, tool string) string {
	if server == "" {
		return tool
	}
	return "mcp__" + server + "__" + tool
}

func flattenCodexMCP(item codexThreadItem) (string, bool) {
	if item.Error != nil && item.Error.Message != "" {
		return item.Error.Message, true
	}
	if item.Result == nil {
		return "", item.Status == "failed"
	}
	return flattenContent(item.Result.Content), item.Status == "failed"
}

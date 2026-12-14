package gateway

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
)

type usageMetrics struct {
	Model           string
	InputTokens     int64
	OutputTokens    int64
	CacheReadTokens int64
}

// --- Anthropic -> OpenAI Chat Completions Translation ---

type anthropicThinking struct {
	Type         string `json:"type"`
	BudgetTokens int    `json:"budget_tokens,omitempty"`
}

type anthropicRequest struct {
	Model         string             `json:"model"`
	System        json.RawMessage    `json:"system,omitempty"`
	Messages      []anthropicMessage `json:"messages"`
	Tools         []anthropicTool    `json:"tools,omitempty"`
	ToolChoice    json.RawMessage    `json:"tool_choice,omitempty"`
	MaxTokens     int                `json:"max_tokens,omitempty"`
	Temperature   *float64           `json:"temperature,omitempty"`
	TopP          *float64           `json:"top_p,omitempty"`
	StopSequences []string           `json:"stop_sequences,omitempty"`
	Stream        bool               `json:"stream,omitempty"`
	Thinking      *anthropicThinking `json:"thinking,omitempty"`
	OutputConfig  *struct {
		Effort string `json:"effort,omitempty"`
	} `json:"output_config,omitempty"`
}

type anthropicMessage struct {
	Role    string          `json:"role"`
	Content json.RawMessage `json:"content"`
}

type anthropicBlock struct {
	Type      string          `json:"type"`
	Text      string          `json:"text,omitempty"`
	Thinking  string          `json:"thinking,omitempty"`
	ID        string          `json:"id,omitempty"`
	Name      string          `json:"name,omitempty"`
	Input     json.RawMessage `json:"input,omitempty"`
	ToolUseID string          `json:"tool_use_id,omitempty"`
	Content   json.RawMessage `json:"content,omitempty"`
}

type anthropicTool struct {
	Type        string          `json:"type,omitempty"`
	Name        string          `json:"name"`
	Description string          `json:"description,omitempty"`
	InputSchema json.RawMessage `json:"input_schema,omitempty"`
}

func isEmptyJSONSchema(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) || bytes.Equal(trimmed, []byte("{}"))
}

// isAnthropicServerTool identifies Anthropic server-side built-in tools
// (such as web_search_20250305, web_fetch_*, code_execution_*) that carry a
// non-custom type and omit input_schema, which third-party compatible APIs reject.
func isAnthropicServerTool(t anthropicTool) bool {
	return t.Type != "" && t.Type != "custom" && isEmptyJSONSchema(t.InputSchema)
}

func normalizeToolSchema(raw json.RawMessage) json.RawMessage {
	if isEmptyJSONSchema(raw) {
		return json.RawMessage(`{"type":"object","properties":{}}`)
	}
	var m map[string]any
	if err := json.Unmarshal(raw, &m); err != nil || m == nil {
		return raw
	}
	changed := false
	if tp, ok := m["type"].(string); !ok || strings.TrimSpace(tp) == "" {
		m["type"] = "object"
		changed = true
	}
	if tp, _ := m["type"].(string); tp == "object" {
		if _, hasProps := m["properties"]; !hasProps {
			m["properties"] = map[string]any{}
			changed = true
		}
	}
	if !changed {
		return raw
	}
	b, err := json.Marshal(m)
	if err != nil {
		return raw
	}
	return b
}

func sanitizeAnthropicRequestForCompatibleUpstream(raw []byte) []byte {
	var reqMap map[string]any
	if err := json.Unmarshal(raw, &reqMap); err != nil || reqMap == nil {
		return raw
	}
	rawTools, ok := reqMap["tools"].([]any)
	if !ok || len(rawTools) == 0 {
		return raw
	}

	strippedNames := map[string]bool{}
	filtered := make([]any, 0, len(rawTools))
	changed := false

	for _, item := range rawTools {
		toolMap, ok := item.(map[string]any)
		if !ok {
			filtered = append(filtered, item)
			continue
		}
		tp, _ := toolMap["type"].(string)
		name, _ := toolMap["name"].(string)
		var schemaRaw json.RawMessage
		if s, hasSchema := toolMap["input_schema"]; hasSchema && s != nil {
			schemaRaw, _ = json.Marshal(s)
		}
		if tp != "" && tp != "custom" && isEmptyJSONSchema(schemaRaw) {
			if name != "" {
				strippedNames[name] = true
			}
			changed = true
			continue
		}
		normalized := normalizeToolSchema(schemaRaw)
		if !bytes.Equal(bytes.TrimSpace(schemaRaw), bytes.TrimSpace(normalized)) {
			var normObj any
			if json.Unmarshal(normalized, &normObj) == nil {
				toolMap["input_schema"] = normObj
				changed = true
			}
		}
		filtered = append(filtered, toolMap)
	}

	if !changed {
		return raw
	}
	if len(filtered) == 0 {
		delete(reqMap, "tools")
		delete(reqMap, "tool_choice")
	} else {
		reqMap["tools"] = filtered
		if tc, ok := reqMap["tool_choice"].(map[string]any); ok {
			tcType, _ := tc["type"].(string)
			tcName, _ := tc["name"].(string)
			if tcType == "tool" && strippedNames[tcName] {
				delete(reqMap, "tool_choice")
			}
		}
	}
	b, err := json.Marshal(reqMap)
	if err != nil {
		return raw
	}
	return b
}

type openAIReasoningDetail struct {
	Type    string `json:"type,omitempty"`
	Text    string `json:"text,omitempty"`
	Summary string `json:"summary,omitempty"`
}

type openAIChatRequest struct {
	Model           string          `json:"model"`
	Messages        []openAIMessage `json:"messages"`
	Tools           []openAITool    `json:"tools,omitempty"`
	MaxTokens       int             `json:"max_tokens,omitempty"`
	Temperature     *float64        `json:"temperature,omitempty"`
	TopP            *float64        `json:"top_p,omitempty"`
	Stop            []string        `json:"stop,omitempty"`
	Stream          bool            `json:"stream,omitempty"`
	StreamOptions   map[string]any  `json:"stream_options,omitempty"`
	ReasoningEffort string          `json:"reasoning_effort,omitempty"`
}

type openAIMessage struct {
	Role             string                  `json:"role"`
	Content          any                     `json:"content,omitempty"`
	ReasoningContent string                  `json:"reasoning_content,omitempty"`
	Reasoning        string                  `json:"reasoning,omitempty"`
	ReasoningDetails []openAIReasoningDetail `json:"reasoning_details,omitempty"`
	ToolCallID       string                  `json:"tool_call_id,omitempty"`
	ToolCalls        []openAIToolCall        `json:"tool_calls,omitempty"`
}

type openAIToolCall struct {
	Index    *int               `json:"index,omitempty"`
	ID       string             `json:"id,omitempty"`
	Type     string             `json:"type,omitempty"`
	Function openAIToolFunction `json:"function"`
}

type openAIToolFunction struct {
	Name      string `json:"name,omitempty"`
	Arguments string `json:"arguments,omitempty"`
}

type openAITool struct {
	Type     string            `json:"type"`
	Function openAIToolDefSpec `json:"function"`
}

type openAIToolDefSpec struct {
	Name        string          `json:"name"`
	Description string          `json:"description,omitempty"`
	Parameters  json.RawMessage `json:"parameters,omitempty"`
}

type openAIChatResponse struct {
	ID      string `json:"id"`
	Model   string `json:"model"`
	Choices []struct {
		Index        int           `json:"index"`
		Message      openAIMessage `json:"message"`
		FinishReason string        `json:"finish_reason"`
	} `json:"choices"`
	Usage struct {
		PromptTokens     int64 `json:"prompt_tokens"`
		CompletionTokens int64 `json:"completion_tokens"`
		TotalTokens      int64 `json:"total_tokens"`
	} `json:"usage"`
}

// resolveTranslatedModel preserves explicit per-request/subagent model selections
// when they match the target profile, only falling back to defaultModel when the
// request omitted a model or carries a mismatched family alias (e.g. Claude CLI
// sending "claude-*" to a non-Anthropic/non-OpenRouter OpenAI-compatible profile).
func resolveTranslatedModel(reqModel, defaultModel, provider string, targetAnthropic bool) string {
	m := strings.TrimSpace(reqModel)
	if m == "" {
		return defaultModel
	}
	if defaultModel == "" {
		return m
	}
	lower := strings.ToLower(m)
	prov := strings.ToLower(provider)
	if !targetAnthropic {
		if strings.HasPrefix(lower, "claude-") && prov != "anthropic" && prov != "openrouter" && prov != "custom" && prov != "custom-gateway" {
			return defaultModel
		}
		return m
	}
	// OpenAI client -> Anthropic upstream: map default GPT/o-series names to Anthropic default if targeting Anthropic.
	if (strings.HasPrefix(lower, "gpt-") || strings.HasPrefix(lower, "o1") || strings.HasPrefix(lower, "o3") || strings.HasPrefix(lower, "o4")) && prov == "anthropic" {
		return defaultModel
	}
	return m
}

func translateAnthropicToOpenAIChatReq(raw []byte, defaultModel, provider string) ([]byte, bool, string, error) {
	var in anthropicRequest
	if err := json.Unmarshal(raw, &in); err != nil {
		return nil, false, "", fmt.Errorf("decode anthropic request: %w", err)
	}
	model := resolveTranslatedModel(in.Model, defaultModel, provider, false)

	var msgs []openAIMessage
	if sys := extractAnthropicText(in.System); sys != "" {
		msgs = append(msgs, openAIMessage{Role: "system", Content: sys})
	}

	for _, m := range in.Messages {
		var textStr string
		if json.Unmarshal(m.Content, &textStr) == nil {
			msgs = append(msgs, openAIMessage{Role: m.Role, Content: textStr})
			continue
		}
		var blocks []anthropicBlock
		if json.Unmarshal(m.Content, &blocks) != nil {
			msgs = append(msgs, openAIMessage{Role: m.Role, Content: string(m.Content)})
			continue
		}

		var textParts []string
		var toolCalls []openAIToolCall
		var toolResults []openAIMessage

		for _, b := range blocks {
			switch b.Type {
			case "text":
				textParts = append(textParts, b.Text)
			case "tool_use":
				args := "{}"
				if len(b.Input) > 0 {
					args = string(b.Input)
				}
				toolCalls = append(toolCalls, openAIToolCall{
					ID:   b.ID,
					Type: "function",
					Function: openAIToolFunction{
						Name:      b.Name,
						Arguments: args,
					},
				})
			case "tool_result":
				toolResults = append(toolResults, openAIMessage{
					Role:       "tool",
					ToolCallID: b.ToolUseID,
					Content:    extractAnthropicText(b.Content),
				})
			}
		}

		if len(textParts) > 0 || len(toolCalls) > 0 {
			om := openAIMessage{Role: m.Role}
			if len(textParts) > 0 {
				om.Content = strings.Join(textParts, "\n")
			}
			if len(toolCalls) > 0 {
				om.ToolCalls = toolCalls
			}
			msgs = append(msgs, om)
		}
		msgs = append(msgs, toolResults...)
	}

	out := openAIChatRequest{
		Model:       model,
		Messages:    msgs,
		MaxTokens:   in.MaxTokens,
		Temperature: in.Temperature,
		TopP:        in.TopP,
		Stop:        in.StopSequences,
		Stream:      in.Stream,
	}
	provLower := strings.ToLower(provider)
	if (provLower == "openai" || provLower == "openrouter") && in.OutputConfig != nil && in.OutputConfig.Effort != "" {
		switch strings.ToLower(strings.TrimSpace(in.OutputConfig.Effort)) {
		case "low", "medium", "high":
			out.ReasoningEffort = strings.ToLower(strings.TrimSpace(in.OutputConfig.Effort))
		case "xhigh", "max":
			out.ReasoningEffort = "high"
		}
	}
	if in.Stream {
		out.StreamOptions = map[string]any{"include_usage": true}
	}
	for _, t := range in.Tools {
		if isAnthropicServerTool(t) {
			continue
		}
		out.Tools = append(out.Tools, openAITool{
			Type: "function",
			Function: openAIToolDefSpec{
				Name:        t.Name,
				Description: t.Description,
				Parameters:  normalizeToolSchema(t.InputSchema),
			},
		})
	}

	b, err := json.Marshal(out)
	return b, in.Stream, model, err
}

func extractOpenAIReasoningText(rc, r string, details []openAIReasoningDetail) string {
	if rc != "" {
		return rc
	}
	if r != "" {
		return r
	}
	if len(details) == 0 {
		return ""
	}
	var sb strings.Builder
	for _, d := range details {
		if d.Text != "" {
			sb.WriteString(d.Text)
		} else if d.Summary != "" {
			sb.WriteString(d.Summary)
		}
	}
	return sb.String()
}

type thinkTagMode uint8

const (
	thinkModeInit thinkTagMode = iota
	thinkModeInThink
	thinkModePassthrough
)

// thinkTagParser extracts a leading `<think>...</think>` reasoning section from
// streamed OpenAI-compatible `delta.content` chunks without splitting multi-byte UTF-8 runes.
type thinkTagParser struct {
	mode                 thinkTagMode
	buf                  string
	stripLeadingNewlines bool
	onThinking           func(string)
	onText               func(string)
}

func newThinkTagParser(onThinking, onText func(string)) *thinkTagParser {
	return &thinkTagParser{
		mode:       thinkModeInit,
		onThinking: onThinking,
		onText:     onText,
	}
}

func (p *thinkTagParser) Disable() {
	if p.mode == thinkModeInit && p.buf != "" {
		p.onText(p.buf)
		p.buf = ""
	}
	p.mode = thinkModePassthrough
	p.stripLeadingNewlines = false
}

func (p *thinkTagParser) Feed(chunk string) {
	if chunk == "" {
		return
	}
	switch p.mode {
	case thinkModePassthrough:
		p.emitPassthrough(chunk)
		return
	case thinkModeInit:
		p.buf += chunk
		trimmed := strings.TrimLeft(p.buf, " \t\r\n")
		if trimmed == "" {
			return
		}
		const openTag = "<think>"
		if strings.HasPrefix(trimmed, openTag) {
			p.mode = thinkModeInThink
			p.buf = trimmed[len(openTag):]
			p.drainThink()
			return
		}
		if strings.HasPrefix(openTag, trimmed) {
			return
		}
		p.mode = thinkModePassthrough
		out := p.buf
		p.buf = ""
		p.emitPassthrough(out)
		return
	case thinkModeInThink:
		p.buf += chunk
		p.drainThink()
	}
}

func (p *thinkTagParser) drainThink() {
	const closeTag = "</think>"
	if idx := strings.Index(p.buf, closeTag); idx >= 0 {
		if idx > 0 {
			p.onThinking(p.buf[:idx])
		}
		rest := p.buf[idx+len(closeTag):]
		p.buf = ""
		p.mode = thinkModePassthrough
		p.stripLeadingNewlines = true
		if rest != "" {
			p.emitPassthrough(rest)
		}
		return
	}
	hold := 0
	for n := len(closeTag) - 1; n >= 1; n-- {
		if len(p.buf) >= n && p.buf[len(p.buf)-n:] == closeTag[:n] {
			hold = n
			break
		}
	}
	if len(p.buf) > hold {
		emit := p.buf[:len(p.buf)-hold]
		p.buf = p.buf[len(p.buf)-hold:]
		p.onThinking(emit)
	}
}

func (p *thinkTagParser) emitPassthrough(s string) {
	if p.stripLeadingNewlines {
		s = strings.TrimLeft(s, "\r\n")
		if s == "" {
			return
		}
		p.stripLeadingNewlines = false
	}
	p.onText(s)
}

func (p *thinkTagParser) Flush() {
	if p.buf == "" {
		return
	}
	out := p.buf
	p.buf = ""
	if p.mode == thinkModeInThink {
		p.onThinking(out)
	} else {
		p.emitPassthrough(out)
	}
}

func splitLeadingThinkTag(content string) (string, string) {
	var thinking, text strings.Builder
	p := newThinkTagParser(
		func(s string) { thinking.WriteString(s) },
		func(s string) { text.WriteString(s) },
	)
	p.Feed(content)
	p.Flush()
	return thinking.String(), text.String()
}

func translateOpenAIChatToAnthropicResp(raw []byte, fallbackModel string) ([]byte, usageMetrics, error) {
	var in openAIChatResponse
	if err := json.Unmarshal(raw, &in); err != nil {
		return nil, usageMetrics{}, fmt.Errorf("decode openai response: %w", err)
	}
	model := in.Model
	if model == "" {
		model = fallbackModel
	}
	id := in.ID
	if id == "" {
		id = "msg_navis_shim"
	}

	blocks := make([]map[string]any, 0, 3)
	stopReason := "end_turn"
	if len(in.Choices) > 0 {
		ch := in.Choices[0]
		reasoning := extractOpenAIReasoningText(
			ch.Message.ReasoningContent,
			ch.Message.Reasoning,
			ch.Message.ReasoningDetails,
		)
		textContent, hasText := ch.Message.Content.(string)
		if reasoning == "" && hasText && textContent != "" {
			var splitText string
			reasoning, splitText = splitLeadingThinkTag(textContent)
			textContent = splitText
		}
		if reasoning != "" {
			blocks = append(blocks, map[string]any{"type": "thinking", "thinking": reasoning})
		}
		if hasText && textContent != "" {
			blocks = append(blocks, map[string]any{"type": "text", "text": textContent})
		}
		for _, tc := range ch.Message.ToolCalls {
			var inp json.RawMessage
			if json.Valid([]byte(tc.Function.Arguments)) && strings.TrimSpace(tc.Function.Arguments) != "" {
				inp = json.RawMessage(tc.Function.Arguments)
			} else {
				inp = json.RawMessage("{}")
			}
			blocks = append(blocks, map[string]any{
				"type":  "tool_use",
				"id":    tc.ID,
				"name":  tc.Function.Name,
				"input": inp,
			})
		}
		stopReason = mapOpenAIFinishReason(ch.FinishReason)
	}

	resp := map[string]any{
		"id":          id,
		"type":        "message",
		"role":        "assistant",
		"model":       model,
		"content":     blocks,
		"stop_reason": stopReason,
		"usage": map[string]int64{
			"input_tokens":  in.Usage.PromptTokens,
			"output_tokens": in.Usage.CompletionTokens,
		},
	}
	usage := usageMetrics{
		Model:        model,
		InputTokens:  in.Usage.PromptTokens,
		OutputTokens: in.Usage.CompletionTokens,
	}
	b, err := json.Marshal(resp)
	return b, usage, err
}

// streamOpenAIChatAsAnthropicSSE converts an OpenAI SSE stream into Anthropic Messages SSE events.
func streamOpenAIChatAsAnthropicSSE(w http.ResponseWriter, body io.Reader, fallbackModel string) usageMetrics {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)

	flusher, _ := w.(http.Flusher)
	send := func(event string, data any) {
		b, _ := json.Marshal(data)
		fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, b)
		if flusher != nil {
			flusher.Flush()
		}
	}

	usage := usageMetrics{Model: fallbackModel}
	started := false
	thinkingBlockOpen := false
	thinkingBlockIndex := 0
	textBlockOpen := false
	textBlockIndex := 0
	nextBlockIndex := 0
	stopReason := "end_turn"

	type openToolState struct {
		blockIndex int
		id         string
		name       string
	}
	toolBlocks := map[int]*openToolState{}

	ensureStart := func(id, model string) {
		if started {
			return
		}
		started = true
		if id == "" {
			id = "msg_navis_stream"
		}
		if model != "" {
			usage.Model = model
		}
		send("message_start", map[string]any{
			"type": "message_start",
			"message": map[string]any{
				"id":          id,
				"type":        "message",
				"role":        "assistant",
				"model":       usage.Model,
				"content":     []any{},
				"stop_reason": nil,
				"usage": map[string]int64{
					"input_tokens":  0,
					"output_tokens": 0,
				},
			},
		})
	}

	closeThinkingBlock := func() {
		if thinkingBlockOpen {
			send("content_block_stop", map[string]any{"type": "content_block_stop", "index": thinkingBlockIndex})
			thinkingBlockOpen = false
		}
	}

	closeTextBlock := func() {
		if textBlockOpen {
			send("content_block_stop", map[string]any{"type": "content_block_stop", "index": textBlockIndex})
			textBlockOpen = false
		}
	}

	emitThinking := func(s string) {
		if s == "" {
			return
		}
		closeTextBlock()
		if !thinkingBlockOpen {
			thinkingBlockOpen = true
			thinkingBlockIndex = nextBlockIndex
			nextBlockIndex++
			send("content_block_start", map[string]any{
				"type":          "content_block_start",
				"index":         thinkingBlockIndex,
				"content_block": map[string]any{"type": "thinking", "thinking": ""},
			})
		}
		send("content_block_delta", map[string]any{
			"type":  "content_block_delta",
			"index": thinkingBlockIndex,
			"delta": map[string]any{"type": "thinking_delta", "thinking": s},
		})
	}

	emitText := func(s string) {
		if s == "" {
			return
		}
		closeThinkingBlock()
		if !textBlockOpen {
			textBlockOpen = true
			textBlockIndex = nextBlockIndex
			nextBlockIndex++
			send("content_block_start", map[string]any{
				"type":          "content_block_start",
				"index":         textBlockIndex,
				"content_block": map[string]any{"type": "text", "text": ""},
			})
		}
		send("content_block_delta", map[string]any{
			"type":  "content_block_delta",
			"index": textBlockIndex,
			"delta": map[string]any{"type": "text_delta", "text": s},
		})
	}

	parser := newThinkTagParser(emitThinking, emitText)

	sc := bufio.NewScanner(body)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "" || data == "[DONE]" {
			continue
		}
		var chunk struct {
			ID      string `json:"id"`
			Model   string `json:"model"`
			Choices []struct {
				Delta struct {
					Content          string                  `json:"content"`
					ReasoningContent string                  `json:"reasoning_content"`
					Reasoning        string                  `json:"reasoning"`
					ReasoningDetails []openAIReasoningDetail `json:"reasoning_details"`
					ToolCalls        []openAIToolCall        `json:"tool_calls"`
				} `json:"delta"`
				FinishReason string `json:"finish_reason"`
			} `json:"choices"`
			Usage *struct {
				PromptTokens     int64 `json:"prompt_tokens"`
				CompletionTokens int64 `json:"completion_tokens"`
			} `json:"usage"`
		}
		if json.Unmarshal([]byte(data), &chunk) != nil {
			continue
		}
		ensureStart(chunk.ID, chunk.Model)
		if chunk.Usage != nil {
			usage.InputTokens = chunk.Usage.PromptTokens
			usage.OutputTokens = chunk.Usage.CompletionTokens
		}
		for _, ch := range chunk.Choices {
			if r := extractOpenAIReasoningText(ch.Delta.ReasoningContent, ch.Delta.Reasoning, ch.Delta.ReasoningDetails); r != "" {
				parser.Disable()
				emitThinking(r)
			}
			if ch.Delta.Content != "" {
				parser.Feed(ch.Delta.Content)
			}
			for i, tc := range ch.Delta.ToolCalls {
				idx := i
				if tc.Index != nil {
					idx = *tc.Index
				}
				st, exists := toolBlocks[idx]
				if !exists {
					parser.Flush()
					closeThinkingBlock()
					closeTextBlock()
					st = &openToolState{
						blockIndex: nextBlockIndex,
						id:         tc.ID,
						name:       tc.Function.Name,
					}
					if st.id == "" {
						st.id = fmt.Sprintf("toolu_navis_%d", idx)
					}
					nextBlockIndex++
					toolBlocks[idx] = st
					send("content_block_start", map[string]any{
						"type":  "content_block_start",
						"index": st.blockIndex,
						"content_block": map[string]any{
							"type":  "tool_use",
							"id":    st.id,
							"name":  st.name,
							"input": map[string]any{},
						},
					})
				}
				if tc.Function.Arguments != "" {
					send("content_block_delta", map[string]any{
						"type":  "content_block_delta",
						"index": st.blockIndex,
						"delta": map[string]any{
							"type":         "input_json_delta",
							"partial_json": tc.Function.Arguments,
						},
					})
				}
			}
			if ch.FinishReason != "" {
				stopReason = mapOpenAIFinishReason(ch.FinishReason)
			}
		}
	}

	ensureStart("msg_navis_stream", fallbackModel)
	parser.Flush()
	closeThinkingBlock()
	closeTextBlock()
	for _, st := range toolBlocks {
		send("content_block_stop", map[string]any{"type": "content_block_stop", "index": st.blockIndex})
	}
	send("message_delta", map[string]any{
		"type":  "message_delta",
		"delta": map[string]any{"stop_reason": stopReason},
		"usage": map[string]int64{
			"input_tokens":  usage.InputTokens,
			"output_tokens": usage.OutputTokens,
		},
	})
	send("message_stop", map[string]any{"type": "message_stop"})
	return usage
}

// --- OpenAI Chat Completions -> Anthropic Messages Reverse Translation ---

func translateOpenAIChatToAnthropicReq(raw []byte, defaultModel, provider string) ([]byte, bool, string, error) {
	var in openAIChatRequest
	if err := json.Unmarshal(raw, &in); err != nil {
		return nil, false, "", fmt.Errorf("decode openai chat request: %w", err)
	}
	model := resolveTranslatedModel(in.Model, defaultModel, provider, true)
	maxTokens := in.MaxTokens
	if maxTokens <= 0 {
		maxTokens = 4096
	}

	var sysParts []string
	var outMsgs []anthropicMessage
	for _, m := range in.Messages {
		switch m.Role {
		case "system":
			if s, ok := m.Content.(string); ok {
				sysParts = append(sysParts, s)
			}
		case "tool":
			contentStr, _ := m.Content.(string)
			blocks := []map[string]any{{
				"type":        "tool_result",
				"tool_use_id": m.ToolCallID,
				"content":     contentStr,
			}}
			b, _ := json.Marshal(blocks)
			outMsgs = append(outMsgs, anthropicMessage{Role: "user", Content: b})
		default:
			var blocks []map[string]any
			if s, ok := m.Content.(string); ok && s != "" {
				blocks = append(blocks, map[string]any{"type": "text", "text": s})
			}
			for _, tc := range m.ToolCalls {
				inp := json.RawMessage("{}")
				if json.Valid([]byte(tc.Function.Arguments)) && strings.TrimSpace(tc.Function.Arguments) != "" {
					inp = json.RawMessage(tc.Function.Arguments)
				}
				blocks = append(blocks, map[string]any{
					"type":  "tool_use",
					"id":    tc.ID,
					"name":  tc.Function.Name,
					"input": inp,
				})
			}
			b, _ := json.Marshal(blocks)
			outMsgs = append(outMsgs, anthropicMessage{Role: m.Role, Content: b})
		}
	}

	req := map[string]any{
		"model":      model,
		"max_tokens": maxTokens,
		"messages":   outMsgs,
		"stream":     in.Stream,
	}
	if len(sysParts) > 0 {
		req["system"] = strings.Join(sysParts, "\n")
	}
	if in.Temperature != nil {
		req["temperature"] = *in.Temperature
	}
	if in.TopP != nil {
		req["top_p"] = *in.TopP
	}
	if len(in.Stop) > 0 {
		req["stop_sequences"] = in.Stop
	}
	if len(in.Tools) > 0 {
		tools := make([]anthropicTool, 0, len(in.Tools))
		for _, t := range in.Tools {
			tools = append(tools, anthropicTool{
				Name:        t.Function.Name,
				Description: t.Function.Description,
				InputSchema: normalizeToolSchema(t.Function.Parameters),
			})
		}
		req["tools"] = tools
	}
	b, err := json.Marshal(req)
	return b, in.Stream, model, err
}

func translateAnthropicToOpenAIChatResp(raw []byte, fallbackModel string) ([]byte, usageMetrics, error) {
	var in struct {
		ID         string           `json:"id"`
		Model      string           `json:"model"`
		Content    []anthropicBlock `json:"content"`
		StopReason string           `json:"stop_reason"`
		Usage      struct {
			InputTokens     int64 `json:"input_tokens"`
			OutputTokens    int64 `json:"output_tokens"`
			CacheReadTokens int64 `json:"cache_read_input_tokens"`
		} `json:"usage"`
	}
	if err := json.Unmarshal(raw, &in); err != nil {
		return nil, usageMetrics{}, fmt.Errorf("decode anthropic response: %w", err)
	}
	model := in.Model
	if model == "" {
		model = fallbackModel
	}
	var texts []string
	var toolCalls []openAIToolCall
	for _, blk := range in.Content {
		switch blk.Type {
		case "text":
			texts = append(texts, blk.Text)
		case "tool_use":
			toolCalls = append(toolCalls, openAIToolCall{
				ID:   blk.ID,
				Type: "function",
				Function: openAIToolFunction{
					Name:      blk.Name,
					Arguments: string(blk.Input),
				},
			})
		}
	}
	finish := "stop"
	switch in.StopReason {
	case "tool_use":
		finish = "tool_calls"
	case "max_tokens":
		finish = "length"
	}
	msg := openAIMessage{Role: "assistant", Content: strings.Join(texts, "\n"), ToolCalls: toolCalls}
	resp := map[string]any{
		"id":     in.ID,
		"object": "chat.completion",
		"model":  model,
		"choices": []map[string]any{{
			"index":         0,
			"message":       msg,
			"finish_reason": finish,
		}},
		"usage": map[string]int64{
			"prompt_tokens":     in.Usage.InputTokens,
			"completion_tokens": in.Usage.OutputTokens,
			"total_tokens":      in.Usage.InputTokens + in.Usage.OutputTokens,
		},
	}
	usage := usageMetrics{
		Model:           model,
		InputTokens:     in.Usage.InputTokens,
		OutputTokens:    in.Usage.OutputTokens,
		CacheReadTokens: in.Usage.CacheReadTokens,
	}
	b, err := json.Marshal(resp)
	return b, usage, err
}

// --- Helpers ---

func extractAnthropicText(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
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
			if p.Text != "" {
				texts = append(texts, p.Text)
			}
		}
		return strings.Join(texts, "\n")
	}
	return string(raw)
}

func mapOpenAIFinishReason(reason string) string {
	switch reason {
	case "tool_calls", "function_call":
		return "tool_use"
	case "length":
		return "max_tokens"
	default:
		return "end_turn"
	}
}

func extractUsageFromJSON(raw []byte, fallbackModel string) usageMetrics {
	u := usageMetrics{Model: fallbackModel}
	var m struct {
		Model string `json:"model"`
		Usage struct {
			InputTokens      int64 `json:"input_tokens"`
			OutputTokens     int64 `json:"output_tokens"`
			CacheReadTokens  int64 `json:"cache_read_input_tokens"`
			PromptTokens     int64 `json:"prompt_tokens"`
			CompletionTokens int64 `json:"completion_tokens"`
		} `json:"usage"`
		Response *struct {
			Model string `json:"model"`
			Usage struct {
				InputTokens  int64 `json:"input_tokens"`
				OutputTokens int64 `json:"output_tokens"`
			} `json:"usage"`
		} `json:"response"`
	}
	if json.Unmarshal(raw, &m) != nil {
		return u
	}
	if m.Model != "" {
		u.Model = m.Model
	}
	u.InputTokens = m.Usage.InputTokens
	if u.InputTokens == 0 {
		u.InputTokens = m.Usage.PromptTokens
	}
	u.OutputTokens = m.Usage.OutputTokens
	if u.OutputTokens == 0 {
		u.OutputTokens = m.Usage.CompletionTokens
	}
	u.CacheReadTokens = m.Usage.CacheReadTokens
	if m.Response != nil {
		if m.Response.Model != "" {
			u.Model = m.Response.Model
		}
		if m.Response.Usage.InputTokens > 0 {
			u.InputTokens = m.Response.Usage.InputTokens
		}
		if m.Response.Usage.OutputTokens > 0 {
			u.OutputTokens = m.Response.Usage.OutputTokens
		}
	}
	return u
}

func extractUsageFromSSELine(data string, u *usageMetrics) {
	var ev struct {
		Type    string `json:"type"`
		Model   string `json:"model"`
		Message *struct {
			Model string `json:"model"`
			Usage struct {
				InputTokens     int64 `json:"input_tokens"`
				OutputTokens    int64 `json:"output_tokens"`
				CacheReadTokens int64 `json:"cache_read_input_tokens"`
			} `json:"usage"`
		} `json:"message"`
		Response *struct {
			Model string `json:"model"`
			Usage struct {
				InputTokens  int64 `json:"input_tokens"`
				OutputTokens int64 `json:"output_tokens"`
			} `json:"usage"`
		} `json:"response"`
		Usage *struct {
			InputTokens      int64 `json:"input_tokens"`
			OutputTokens     int64 `json:"output_tokens"`
			PromptTokens     int64 `json:"prompt_tokens"`
			CompletionTokens int64 `json:"completion_tokens"`
		} `json:"usage"`
	}
	if json.Unmarshal([]byte(data), &ev) != nil {
		return
	}
	if ev.Model != "" {
		u.Model = ev.Model
	}
	if ev.Message != nil {
		if ev.Message.Model != "" {
			u.Model = ev.Message.Model
		}
		if ev.Message.Usage.InputTokens > 0 {
			u.InputTokens = ev.Message.Usage.InputTokens
		}
		if ev.Message.Usage.OutputTokens > 0 {
			u.OutputTokens = ev.Message.Usage.OutputTokens
		}
		if ev.Message.Usage.CacheReadTokens > 0 {
			u.CacheReadTokens = ev.Message.Usage.CacheReadTokens
		}
	}
	if ev.Response != nil {
		if ev.Response.Model != "" {
			u.Model = ev.Response.Model
		}
		if ev.Response.Usage.InputTokens > 0 {
			u.InputTokens = ev.Response.Usage.InputTokens
		}
		if ev.Response.Usage.OutputTokens > 0 {
			u.OutputTokens = ev.Response.Usage.OutputTokens
		}
	}
	if ev.Usage != nil {
		if ev.Usage.InputTokens > 0 {
			u.InputTokens = ev.Usage.InputTokens
		} else if ev.Usage.PromptTokens > 0 {
			u.InputTokens = ev.Usage.PromptTokens
		}
		if ev.Usage.OutputTokens > 0 {
			u.OutputTokens = ev.Usage.OutputTokens
		} else if ev.Usage.CompletionTokens > 0 {
			u.OutputTokens = ev.Usage.CompletionTokens
		}
	}
}

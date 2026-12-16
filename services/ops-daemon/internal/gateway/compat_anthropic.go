package gateway

import (
	"bytes"
	"encoding/json"
	"strings"
)

func isEmptyJSONSchema(raw json.RawMessage) bool {
	trimmed := bytes.TrimSpace(raw)
	return len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) || bytes.Equal(trimmed, []byte("{}"))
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

// sanitizeAnthropicRequestForCompatibleUpstream provides minimal defensive tool
// schema normalization for third-party Anthropic-compatible endpoints (DeepSeek,
// Kimi, Zhipu GLM, Qwen, MiniMax): strips Anthropic server-side built-in tools
// lacking input_schema and guarantees zero-arg custom tools carry
// {"type":"object","properties":{}}.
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

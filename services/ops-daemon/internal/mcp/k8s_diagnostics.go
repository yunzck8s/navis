package mcp

import (
	"encoding/json"
	"fmt"
	"sort"
	"time"
	"unicode/utf8"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
)

// Keep watch/UI projections unchanged. MCP only needs enough context to
// choose an event for a subsequent k8s_get_resource call.
type eventSummary struct {
	sortKey        string
	Name           string `json:"name"`
	Namespace      string `json:"namespace"`
	Type           string `json:"type"`
	Reason         string `json:"reason,omitempty"`
	InvolvedObject string `json:"involvedObject,omitempty"`
	LastTimestamp  string `json:"lastTimestamp,omitempty"`
	Count          int64  `json:"count,omitempty"`
	Message        string `json:"message,omitempty"`
	Truncated      bool   `json:"truncated,omitempty"`
}

func summarizeEvent(ev types.CompactItem) eventSummary {
	out := eventSummary{Name: ev.Name, Namespace: ev.Namespace, Type: ev.Status}
	out.Reason, _ = ev.Summary["reason"].(string)
	out.InvolvedObject, _ = ev.Summary["involvedObject"].(string)
	out.Count, _ = ev.Summary["count"].(int64)
	out.LastTimestamp, _ = ev.Summary["lastTimestamp"].(string)
	if out.LastTimestamp == "" {
		out.LastTimestamp = ev.CreationTimestamp
	}
	out.Message, _ = ev.Summary["message"].(string)
	if len(out.Message) > 256 {
		out.Message = diagnosticPrefix(out.Message, 256)
		out.Truncated = true
	}
	// Invert seconds and nanoseconds for descending chronological order
	// with a stable namespaced tie-breaker, including missing timestamps.
	ts, _ := time.Parse(time.RFC3339Nano, out.LastTimestamp)
	out.sortKey = fmt.Sprintf("%012d%09d/%s/%s", 253402300799-ts.Unix(), 999999999-ts.Nanosecond(), ev.Namespace, ev.Name)
	return out
}

func eventSummaryKey(ev eventSummary) string { return ev.sortKey }

func diagnosticPrefix(s string, maxBytes int) string {
	if len(s) <= maxBytes {
		return s
	}
	for maxBytes > 0 && !utf8.RuneStart(s[maxBytes]) {
		maxBytes--
	}
	return s[:maxBytes]
}

func logTailLimit(requested int64) int64 {
	if requested <= 0 {
		return 50
	}
	return min(requested, 500)
}

const logTailBytes = 24 * 1024

func compactLogTail(entries []types.LogEntry, limit int64) ([]types.LogEntry, bool) {
	// FetchRecentLogs merges independently sorted stream batches.
	sort.SliceStable(entries, func(i, j int) bool {
		return entries[i].TsMs < entries[j].TsMs
	})
	if len(entries) == 0 {
		return []types.LogEntry{}, false
	}
	start := len(entries)
	remaining := logTailBytes - 2 // JSON brackets
	for start > 0 && len(entries)-start < int(limit) {
		entry := entries[start-1]
		raw, _ := json.Marshal(entry)
		if len(raw)+1 > remaining {
			if start == len(entries) {
				// JSON escaping can use six bytes per character. Preserve a
				// useful preview even when a single record exceeds the budget.
				entry.Line = diagnosticPrefix(entry.Line, (logTailBytes-512)/6)
				return []types.LogEntry{entry}, true
			}
			break
		}
		remaining -= len(raw) + 1
		start--
	}
	return entries[start:], start > 0
}

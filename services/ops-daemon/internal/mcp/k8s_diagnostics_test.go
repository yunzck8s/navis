package mcp

import (
	"encoding/json"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
)

func TestEventSummaryProjectionAndPagination(t *testing.T) {
	ev := types.CompactItem{
		Name: "warning", Namespace: "test", Status: "Warning",
		Annotations: map[string]string{"noise": "omit-me"},
		Summary: map[string]any{
			"lastTimestamp": "2026-12-16T08:00:00.005+08:00",
			"reason":        "BackOff", "count": int64(3),
			"involvedObject": "Pod/api", "message": strings.Repeat("中", 100),
		},
	}
	newest := summarizeEvent(ev)
	if newest.Count != 3 || newest.InvolvedObject != "Pod/api" || !newest.Truncated ||
		!utf8.ValidString(newest.Message) || len(newest.Message) > 256 {
		t.Fatalf("invalid event projection: %+v", newest)
	}
	raw, _ := json.Marshal(newest)
	if strings.Contains(string(raw), "omit-me") || strings.Contains(string(raw), "sortKey") {
		t.Fatalf("unnecessary metadata returned: %s", raw)
	}
	items := []eventSummary{
		summarizeEvent(types.CompactItem{Name: "old", CreationTimestamp: "2026-12-16T00:00:00Z"}),
		newest,
	}
	page, cursor, err := listPage(items, 1, "", eventSummaryKey)
	if err != nil || len(page) != 1 || page[0].Name != "warning" || cursor == "" {
		t.Fatalf("first page: %v %q %v", page, cursor, err)
	}
	page, cursor, err = listPage(items, 1, cursor, eventSummaryKey)
	if err != nil || len(page) != 1 || page[0].Name != "old" || cursor != "" {
		t.Fatalf("last page: %v %q %v", page, cursor, err)
	}
}

func TestCompactLogTail(t *testing.T) {
	if logTailLimit(-1) != 50 || logTailLimit(3) != 3 || logTailLimit(5000) != 500 {
		t.Fatal("invalid tail limit")
	}
	empty, clipped := compactLogTail(nil, 1)
	if empty == nil || clipped {
		t.Fatal("empty logs must serialize as an empty array")
	}
	logs := []types.LogEntry{{TsMs: 2, Container: "a"}, {TsMs: 3, Container: "b"}, {TsMs: 1, Container: "a"}}
	tail, clipped := compactLogTail(logs, 2)
	if !clipped || len(tail) != 2 || tail[0].TsMs != 2 || tail[1].TsMs != 3 {
		t.Fatalf("wrong merged tail: %v", tail)
	}
	for _, line := range []string{strings.Repeat("中", 10000), strings.Repeat("<", 5000)} {
		tail, clipped = compactLogTail([]types.LogEntry{{Line: line}}, 1)
		raw, _ := json.Marshal(tail)
		if !clipped || len(raw) > logTailBytes || len(tail) != 1 || !utf8.ValidString(tail[0].Line) {
			t.Fatalf("oversized record: %d bytes, clipped=%v", len(raw), clipped)
		}
	}
}

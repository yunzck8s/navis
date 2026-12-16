package mcp

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
)

func TestListPageStableAcrossMutations(t *testing.T) {
	key := func(s string) string { return s }
	items := []string{"b/pod", "a/pod", "c/pod"}
	first, cursor, err := listPage(items, 2, "", key)
	if err != nil || cursor == "" || !slices.Equal(first, []string{"a/pod", "b/pod"}) {
		t.Fatalf("first: %v %q %v", first, cursor, err)
	}
	second, next, err := listPage([]string{"c/pod", "a/another"}, 1, cursor, key)
	if err != nil || next != "" || !slices.Equal(second, []string{"c/pod"}) {
		t.Fatalf("second: %v %q %v", second, next, err)
	}
	for _, limit := range []int{-1, 101} {
		if _, _, err := listPage(items, limit, "", key); err == nil {
			t.Fatalf("accepted invalid limit %d", limit)
		}
	}
	if _, _, err := listPage(items, 0, "?!", key); err == nil {
		t.Fatal("accepted malformed cursor")
	}
	var many []string
	for i := range 26 {
		many = append(many, fmt.Sprintf("node-%02d", i))
	}
	if page, cursor, err := listPage(many, 0, "", key); len(page) != 25 || cursor == "" || err != nil {
		t.Fatalf("default page: %v %q %v", page, cursor, err)
	}
}

func TestResourceRowOnlyIncludesDiagnosticFields(t *testing.T) {
	for _, tc := range []struct {
		gvr  string
		want string
	}{
		{"v1/nodes", `"internalIP":"10.0.0.1"`},
		{"v1/pods", `"restarts":0`},
		{"apps/v1/deployments", `"replicas":3`},
	} {
		item := types.CompactItem{
			Name: "web", Status: "Ready",
			Annotations: map[string]string{"extra": strings.Repeat("x", 10000)},
			Summary: map[string]any{
				"roles": []string{"worker"}, "internalIP": "10.0.0.1",
				"restarts": 0, "replicas": 3, "containers": []string{"extra"},
			},
		}
		raw, err := json.Marshal(resourceRow(item, tc.gvr, ""))
		if err != nil || !strings.Contains(string(raw), tc.want) || strings.Contains(string(raw), "extra") {
			t.Fatalf("%s summary: %s %v", tc.gvr, raw, err)
		}
	}
}

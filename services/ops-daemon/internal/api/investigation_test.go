package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/mcp"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

type investigationWatcher struct {
	types.WatchProvider
	calls atomic.Int32
}

func (w *investigationWatcher) ListResources(ctx context.Context, cluster string, gvr types.GVR, ns []string) ([]types.CompactItem, error) {
	w.calls.Add(1)
	if cluster != "dev" || !gvr.Namespaced || !slices.Equal(ns, []string{"orders"}) || !mcp.ReadOnlyFromContext(ctx) {
		return nil, mcp.ErrLeaseSessionMismatch
	}
	return []types.CompactItem{{Namespace: "orders", Name: "order-1"}}, nil
}

func TestInvestigationLeases(t *testing.T) {
	srv, ctrl, gw, master, ws := setupE2EServer(t)
	ctx := t.Context()
	if err := srv.store.RegisterSessionIdentity(ctx, "parent", ws, false); err != nil {
		t.Fatal(err)
	}
	var otherCalls atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		otherCalls.Add(1)
		w.WriteHeader(200)
	}))
	defer other.Close()
	var upstreamStatus atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if upstreamStatus.Load() == 307 {
			w.Header().Set("Location", other.URL)
		}
		w.WriteHeader(int(upstreamStatus.Load()))
	}))
	defer upstream.Close()
	profile := store.ModelProfile{ID: "investigate", Name: "Primary", Track: store.TrackAPIKey, Provider: "custom",
		Protocol: store.ProtocolOpenAIChat, Model: "local", BaseURL: upstream.URL, AuthHeader: store.AuthNone, Enabled: true, FallbackIDs: []string{"other"}}
	fallback := profile
	fallback.ID, fallback.Name, fallback.BaseURL, fallback.FallbackIDs = "other", "Fallback", other.URL, nil
	for _, p := range []store.ModelProfile{fallback, profile} {
		if err := srv.store.UpsertProfile(ctx, p); err != nil {
			t.Fatal(err)
		}
	}

	// Exercise the real SDK and tool handlers with a local watch provider.
	watcher := &investigationWatcher{}
	server := mcp.New("test", master, ws, srv.store, srv.gate, mcp.WithK8s(mcp.K8sServices{Watcher: watcher}))
	server.SetTokenValidator(srv.validMCPLeaseToken)
	endpoint := httptest.NewServer(server.Handler())
	defer endpoint.Close()
	allTools := []string{"k8s_list_resources", "k8s_get_pod_logs", "k8s_get_events"}
	for _, path := range []string{"/api/mcp-leases", "/api/leases"} {
		t.Run(path, func(t *testing.T) {
			body := map[string]any{"sessionId": "parent", "taskScope": "child", "profileId": profile.ID, "readOnly": false}
			scope := mcp.InvestigationScope{ClusterID: "dev", Namespace: "orders", Tools: allTools}
			issue := func(input any, ttl any, want int) string {
				t.Helper()
				body["ttlSeconds"], body["investigation"] = ttl, input
				status, raw := doAuthJSON(t, "POST", ctrl.URL+path, master, body)
				if status != want {
					t.Fatalf("lease: status %d, want %d", status, want)
				}
				if status != 200 {
					return ""
				}
				var lease struct {
					Token                string
					ReadOnly             bool
					InvestigationVersion int
					ExpiresAt            time.Time
				}
				if err := json.Unmarshal(raw, &lease); err != nil || lease.Token == "" || !lease.ReadOnly ||
					lease.InvestigationVersion != 1 || time.Until(lease.ExpiresAt) <= 0 || time.Until(lease.ExpiresAt) > 15*time.Minute {
					t.Fatalf("invalid scope confirmation: %v", err)
				}
				return lease.Token
			}
			for _, ttl := range []any{nil, 0, -1, 1.5, 901} {
				issue(scope, ttl, 400)
			}
			issue(nil, 60, 400)
			for _, bad := range []mcp.InvestigationScope{
				{ClusterID: "dev", Namespace: "*", Tools: allTools},
				{ClusterID: "dev", Namespace: "orders", Tools: []string{"k8s_get_resource"}},
				{ClusterID: "dev", Namespace: "orders"},
				{ClusterID: "", Namespace: "orders", Tools: allTools},
			} {
				issue(bad, 60, 400)
			}
			limited := scope
			limited.Tools = []string{"k8s_get_events"}
			token := issue(limited, 900, 200)
			status, out := callMCPMethod(t, endpoint.URL, token, "parent", "tools/list", map[string]any{})
			result, _ := out["result"].(map[string]any)
			tools, _ := result["tools"].([]any)
			if status != 200 || len(tools) != 1 || tools[0].(map[string]any)["name"] != "k8s_get_events" {
				t.Fatalf("unexpected tools/list: %v", out)
			}
			call := func(name string, args map[string]any, denied bool) {
				t.Helper()
				code, resp, raw := callMCPToolWithMeta(t, endpoint.URL, token, "parent", name, args, nil)
				res, _ := resp["result"].(map[string]any)
				if code != 200 || (denied && !strings.Contains(raw, "outside investigation scope")) ||
					(!denied && (res == nil || res["isError"] == true)) {
					t.Fatalf("tool %s, expected denied=%t, got %d %s", name, denied, code, raw)
				}
			}
			list := map[string]any{"clusterId": "dev", "gvr": "v1/pods", "namespaces": []string{"orders"}}
			call("k8s_list_resources", list, true)
			token = issue(scope, 900, 200)
			start := watcher.calls.Load()
			call("navis_workspace_info", map[string]any{}, true)
			call("k8s_list_clusters", map[string]any{}, true)
			call("k8s_delete_resource", map[string]any{}, true)
			call("k8s_get_events", map[string]any{"clusterId": "dev"}, true)
			call("k8s_get_events", map[string]any{"clusterId": "other", "namespace": "orders"}, true)
			call("k8s_get_pod_logs", map[string]any{"clusterId": "dev", "namespace": "other", "pod": "p"}, true)
			call("k8s_get_pod_logs", map[string]any{"clusterId": "dev", "namespace": "orders", "pod": "../p"}, true)
			for _, ns := range [][]string{{}, {"*"}, {"orders", "other"}, {"other"}} {
				call("k8s_list_resources", map[string]any{"clusterId": "dev", "gvr": "v1/pods", "namespaces": ns}, true)
			}
			for _, gvr := range []string{"v1/nodes", "v1/secrets", "v1/configmaps", "other/v1/pods"} {
				call("k8s_list_resources", map[string]any{"clusterId": "dev", "gvr": gvr, "namespaces": []string{"orders"}}, true)
			}
			list["detail"] = "full"
			call("k8s_list_resources", list, true)
			delete(list, "detail")
			call("k8s_list_resources", list, false)
			list["gvr"] = "discovery.k8s.io/v1/endpointslices"
			call("k8s_list_resources", list, false)
			call("k8s_get_events", map[string]any{"clusterId": "dev", "namespace": "orders"}, false)
			if watcher.calls.Load() != start+3 {
				t.Fatal("unexpected Kubernetes calls")
			}

			if path == "/api/leases" {
				proxy := gw.URL + "/proxy/investigate/v1/chat/completions"
				for _, tc := range []struct{ upstream, want int }{{429, 429}, {503, 503}, {307, 502}} {
					upstreamStatus.Store(int32(tc.upstream))
					if code, _ := doAuthJSON(t, "POST", proxy, token, map[string]any{"model": "local"}); code != tc.want {
						t.Fatalf("proxy status %d, want %d", code, tc.want)
					}
				}
				profile.BaseURL = other.URL
				if err := srv.store.UpsertProfile(ctx, profile); err != nil {
					t.Fatal(err)
				}
				if code, _ := doAuthJSON(t, "POST", proxy, token, map[string]any{}); code != 401 {
					t.Fatalf("changed route: %d", code)
				}
				if otherCalls.Load() != 0 {
					t.Fatal("received request on unauthorized endpoint")
				}
			}
			prev := srv.now
			srv.now = func() time.Time { return time.Now().Add(16 * time.Minute) }
			defer func() { srv.now = prev }()
			if code, _ := callMCPMethod(t, endpoint.URL, token, "parent", "tools/list", map[string]any{}); code != 401 {
				t.Fatalf("expired lease: %d", code)
			}
		})
	}
}

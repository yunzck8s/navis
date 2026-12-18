package mcp_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	authv1 "k8s.io/api/authorization/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/version"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/actions"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/cluster"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/helm"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/kubeconfig"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/metrics"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/stream"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/watch"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/mcp"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/policy"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

type mockK8sState struct {
	mu          sync.Mutex
	cmData      map[string]any
	replicas    int64
	nodeCordoned bool
	deletedCM   bool
}

func startMockK8sAPIServer(t *testing.T, state *mockK8sState) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		state.mu.Lock()
		defer state.mu.Unlock()

		switch {
		case r.URL.Path == "/version":
			_ = json.NewEncoder(w).Encode(version.Info{GitVersion: "v1.31.2"})

		case r.URL.Path == "/api":
			_ = json.NewEncoder(w).Encode(metav1.APIVersions{Versions: []string{"v1"}})

		case r.URL.Path == "/api/v1":
			_ = json.NewEncoder(w).Encode(metav1.APIResourceList{
				GroupVersion: "v1",
				APIResources: []metav1.APIResource{
					{Name: "configmaps", Namespaced: true, Kind: "ConfigMap", Verbs: []string{"get", "list", "create", "update", "patch", "delete"}},
					{Name: "secrets", Namespaced: true, Kind: "Secret", Verbs: []string{"get", "list"}},
					{Name: "pods", Namespaced: true, Kind: "Pod", Verbs: []string{"get", "list"}},
					{Name: "events", Namespaced: true, Kind: "Event", Verbs: []string{"get", "list"}},
					{Name: "nodes", Namespaced: false, Kind: "Node", Verbs: []string{"get", "list", "patch"}},
					{Name: "namespaces", Namespaced: false, Kind: "Namespace", Verbs: []string{"get", "list"}},
				},
			})

		case r.URL.Path == "/apis":
			_ = json.NewEncoder(w).Encode(metav1.APIGroupList{
				Groups: []metav1.APIGroup{
					{
						Name:             "apps",
						Versions:         []metav1.GroupVersionForDiscovery{{GroupVersion: "apps/v1", Version: "v1"}},
						PreferredVersion: metav1.GroupVersionForDiscovery{GroupVersion: "apps/v1", Version: "v1"},
					},
					{
						Name:             "apiextensions.k8s.io",
						Versions:         []metav1.GroupVersionForDiscovery{{GroupVersion: "apiextensions.k8s.io/v1", Version: "v1"}},
						PreferredVersion: metav1.GroupVersionForDiscovery{GroupVersion: "apiextensions.k8s.io/v1", Version: "v1"},
					},
				},
			})

		case r.URL.Path == "/apis/apps/v1":
			_ = json.NewEncoder(w).Encode(metav1.APIResourceList{
				GroupVersion: "apps/v1",
				APIResources: []metav1.APIResource{
					{Name: "deployments", Namespaced: true, Kind: "Deployment", Verbs: []string{"get", "list", "patch", "delete"}},
				},
			})

		case r.URL.Path == "/apis/apiextensions.k8s.io/v1":
			_ = json.NewEncoder(w).Encode(metav1.APIResourceList{
				GroupVersion: "apiextensions.k8s.io/v1",
				APIResources: []metav1.APIResource{
					{Name: "customresourcedefinitions", Namespaced: false, Kind: "CustomResourceDefinition", Verbs: []string{"get", "list"}},
				},
			})

		case r.URL.Path == "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews" && r.Method == http.MethodPost:
			_ = json.NewEncoder(w).Encode(authv1.SelfSubjectAccessReview{
				Status: authv1.SubjectAccessReviewStatus{Allowed: true},
			})

		case r.URL.Path == "/api/v1/namespaces/default/secrets/db-creds" && r.Method == http.MethodGet:
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "v1",
				"kind":       "Secret",
				"metadata": map[string]any{
					"name":      "db-creds",
					"namespace": "default",
					"uid":       "sec-1",
					"annotations": map[string]any{
						"kubectl.kubernetes.io/last-applied-configuration": `{"data":{"password":"c3VwZXItc2VjcmV0"}}`,
						"safe/ann": "ok",
					},
				},
				"type":       "Opaque",
				"data":       map[string]any{"password": "c3VwZXItc2VjcmV0"},
				"stringData": map[string]any{"token": "raw-secret-token"},
			})

		case r.URL.Path == "/api/v1/secrets" && r.Method == http.MethodGet:
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "v1",
				"kind":       "SecretList",
				"metadata":   map[string]any{"resourceVersion": "10"},
				"items": []map[string]any{{
					"apiVersion": "v1",
					"kind":       "Secret",
					"metadata": map[string]any{
						"name":      "db-creds",
						"namespace": "default",
						"uid":       "sec-1",
						"annotations": map[string]any{
							"kubectl.kubernetes.io/last-applied-configuration": `{"data":{"password":"c3VwZXItc2VjcmV0"}}`,
							"safe/ann": "ok",
						},
					},
					"type": "Opaque",
					"data": map[string]any{"password": "c3VwZXItc2VjcmV0"},
				}},
			})

		case r.URL.Path == "/api/v1/events" && r.Method == http.MethodGet:
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "v1",
				"kind":       "EventList",
				"metadata":   map[string]any{"resourceVersion": "11"},
				"items": []map[string]any{
					{
						"apiVersion":     "v1",
						"kind":           "Event",
						"metadata":       map[string]any{"name": "ev-warn", "namespace": "default", "uid": "ev-1"},
						"type":           "Warning",
						"reason":         "BackOff",
						"message":        "Back-off restarting failed container",
						"involvedObject": map[string]any{"kind": "Pod", "name": "api-pod"},
					},
					{
						"apiVersion":     "v1",
						"kind":           "Event",
						"metadata":       map[string]any{"name": "ev-norm", "namespace": "default", "uid": "ev-2"},
						"type":           "Normal",
						"reason":         "Scheduled",
						"message":        "Successfully assigned default/web-pod",
						"involvedObject": map[string]any{"kind": "Pod", "name": "web-pod"},
					},
				},
			})

		case r.URL.Path == "/apis/apiextensions.k8s.io/v1/customresourcedefinitions" && r.Method == http.MethodGet:
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "apiextensions.k8s.io/v1",
				"kind":       "CustomResourceDefinitionList",
				"metadata":   map[string]any{"resourceVersion": "12"},
				"items": []map[string]any{{
					"apiVersion": "apiextensions.k8s.io/v1",
					"kind":       "CustomResourceDefinition",
					"metadata":   map[string]any{"name": "certificates.cert-manager.io", "uid": "crd-1"},
					"spec": map[string]any{
						"group": "cert-manager.io",
						"scope": "Namespaced",
						"names": map[string]any{
							"plural":   "certificates",
							"singular": "certificate",
							"kind":     "Certificate",
						},
						"versions": []map[string]any{{
							"name":    "v1",
							"served":  true,
							"storage": true,
						}},
					},
				}},
			})

		case r.URL.Path == "/api/v1/namespaces/default/secrets/app-sec":
			switch r.Method {
			case http.MethodGet:
				w.WriteHeader(http.StatusNotFound)
				_ = json.NewEncoder(w).Encode(metav1.Status{
					TypeMeta: metav1.TypeMeta{APIVersion: "v1", Kind: "Status"},
					Status:   metav1.StatusFailure,
					Reason:   metav1.StatusReasonNotFound,
					Code:     http.StatusNotFound,
				})
			case http.MethodPatch:
				_ = json.NewEncoder(w).Encode(map[string]any{
					"apiVersion": "v1",
					"kind":       "Secret",
					"metadata":   map[string]any{"name": "app-sec", "namespace": "default", "uid": "sec-app"},
					"stringData": map[string]any{"apiKey": "super-secret-value-123"},
				})
			}

		case r.URL.Path == "/api/v1/namespaces/default/configmaps/app-cfg":
			switch r.Method {
			case http.MethodGet:
				if state.deletedCM {
					w.WriteHeader(http.StatusNotFound)
					_ = json.NewEncoder(w).Encode(metav1.Status{
						TypeMeta: metav1.TypeMeta{APIVersion: "v1", Kind: "Status"},
						Status:   metav1.StatusFailure,
						Reason:   metav1.StatusReasonNotFound,
						Code:     http.StatusNotFound,
					})
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{
					"apiVersion": "v1",
					"kind":       "ConfigMap",
					"metadata":   map[string]any{"name": "app-cfg", "namespace": "default", "uid": "cm-1"},
					"data":       state.cmData,
				})
			case http.MethodPatch:
				bodyBytes, _ := io.ReadAll(r.Body)
				var incoming map[string]any
				_ = json.Unmarshal(bodyBytes, &incoming)
				dataMap, _ := incoming["data"].(map[string]any)
				isDryRun := slices.Contains(r.URL.Query()["dryRun"], "All")
				if !isDryRun && dataMap != nil {
					state.cmData = dataMap
				}
				respData := state.cmData
				if dataMap != nil {
					respData = dataMap
				}
				_ = json.NewEncoder(w).Encode(map[string]any{
					"apiVersion": "v1",
					"kind":       "ConfigMap",
					"metadata":   map[string]any{"name": "app-cfg", "namespace": "default", "uid": "cm-1"},
					"data":       respData,
				})
			case http.MethodDelete:
				state.deletedCM = true
				_ = json.NewEncoder(w).Encode(map[string]any{"apiVersion": "v1", "kind": "Status", "status": "Success"})
			}

		case r.URL.Path == "/apis/apps/v1/namespaces/default/deployments/web/scale":
			if r.Method == http.MethodGet {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"apiVersion": "autoscaling/v1",
					"kind":       "Scale",
					"metadata":   map[string]any{"name": "web", "namespace": "default"},
					"spec":       map[string]any{"replicas": state.replicas},
				})
				return
			}
			if r.Method == http.MethodPut {
				var body map[string]any
				_ = json.NewDecoder(r.Body).Decode(&body)
				if spec, ok := body["spec"].(map[string]any); ok {
					if rFloat, ok := spec["replicas"].(float64); ok {
						state.replicas = int64(rFloat)
					}
				}
				_ = json.NewEncoder(w).Encode(body)
				return
			}

		case r.URL.Path == "/apis/apps/v1/namespaces/default/deployments/web" && r.Method == http.MethodGet:
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "apps/v1",
				"kind":       "Deployment",
				"metadata":   map[string]any{"name": "web", "namespace": "default", "uid": "dep-1"},
				"spec":       map[string]any{"replicas": state.replicas},
			})

		case r.URL.Path == "/api/v1/nodes/node-1" && r.Method == http.MethodPatch:
			state.nodeCordoned = true
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "v1",
				"kind":       "Node",
				"metadata":   map[string]any{"name": "node-1"},
				"spec":       map[string]any{"unschedulable": true},
			})

		default:
			w.WriteHeader(http.StatusNotFound)
			_ = json.NewEncoder(w).Encode(metav1.Status{
				TypeMeta: metav1.TypeMeta{APIVersion: "v1", Kind: "Status"},
				Status:   metav1.StatusFailure,
				Reason:   metav1.StatusReasonNotFound,
				Code:     http.StatusNotFound,
			})
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func setupK8sMCPTestEnv(t *testing.T, state *mockK8sState) (*mcp.Server, *store.Store, *policy.ApprovalGate, *eventbus.Bus, string) {
	t.Helper()
	ctx := context.Background()
	tmp := t.TempDir()
	st, err := store.Open(filepath.Join(tmp, "ops.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	bus := eventbus.New()
	apiSrv := startMockK8sAPIServer(t, state)

	homeDir := filepath.Join(tmp, "home")
	kubeDir := filepath.Join(homeDir, ".kube")
	if err := os.MkdirAll(kubeDir, 0o755); err != nil {
		t.Fatal(err)
	}
	cfgPath := filepath.Join(kubeDir, "config")
	kubeYAML := fmt.Sprintf(`apiVersion: v1
kind: Config
clusters:
- name: mock-c
  cluster:
    server: %s
users:
- name: mock-u
  user:
    token: tok
contexts:
- name: mock-ctx
  context:
    cluster: mock-c
    user: mock-u
current-context: mock-ctx
`, apiSrv.URL)
	if err := os.WriteFile(cfgPath, []byte(kubeYAML), 0o600); err != nil {
		t.Fatal(err)
	}

	kc := kubeconfig.NewManager(st, bus, kubeconfig.Options{HomeDir: homeDir, DisableEnvDiscovery: true})
	if err := kc.Rescan(ctx); err != nil {
		t.Fatalf("kc.Rescan: %v", err)
	}
	t.Cleanup(func() { _ = kc.Close() })

	clMgr := cluster.NewManager(st, kc, bus, cluster.Options{})
	if err := clMgr.Start(ctx); err != nil {
		t.Fatalf("clMgr.Start: %v", err)
	}
	t.Cleanup(func() { _ = clMgr.Close() })

	cid := kubeconfig.ComputeClusterID(cfgPath, "mock-ctx")
	if _, err := clMgr.Connect(ctx, cid); err != nil {
		t.Fatalf("clMgr.Connect: %v", err)
	}

	crdReg := watch.NewCRDRegistry(clMgr, watch.CRDOptions{})
	t.Cleanup(func() { _ = crdReg.Close() })
	mux := watch.NewMultiplexer(clMgr, crdReg, watch.Options{})
	t.Cleanup(func() { _ = mux.Close() })

	// Register test root sessions used by K8s MCP tests (R03 fail-closed root identity).
	for _, sid := range []string{"sess-1", "sess-secret-deny", "sess-k8s-hitl", "sess-sec-audit", "sess-ssrf"} {
		if err := st.RegisterSessionIdentity(ctx, sid, tmp, false); err != nil {
			t.Fatalf("RegisterSessionIdentity(%s): %v", sid, err)
		}
	}

	gate := policy.NewApprovalGate(st, bus, 5*time.Second)
	mcpSrv := mcp.New("0.2.0-test", "mcp-secret", tmp, st, gate, mcp.WithK8s(mcp.K8sServices{
		Clusters: clMgr,
		Watcher:  mux,
		CRDs:     crdReg,
		Logs:     stream.NewLogStreamer(clMgr),
		Exec:     stream.NewExecManager(clMgr),
		Mutator:  actions.NewMutator(clMgr),
		Applier:  actions.NewApplier(clMgr),
		Helm:     helm.NewClient(clMgr),
		Metrics:  metrics.NewProvider(clMgr),
	}))
	return mcpSrv, st, gate, bus, cid
}

func invokeMCP(t *testing.T, handler http.Handler, sessID, method string, params map[string]any) (int, map[string]any) {
	t.Helper()
	body, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  method,
		"params":  params,
	})
	req := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer mcp-secret")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if sessID != "" {
		req.Header.Set(mcp.SessionIDHeader, sessID)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	var out map[string]any
	_ = decodeMCPHTTPResponse(rec.Header().Get("Content-Type"), rec.Body.Bytes(), &out)
	return rec.Code, out
}

func TestK8sListResourcePages(t *testing.T) {
	srv, _, _, _, cid := setupK8sMCPTestEnv(t, &mockK8sState{})
	handler := srv.Handler()
	cursor := ""
	for i, expected := range []string{"ev-norm", "ev-warn"} {
		_, body := invokeMCP(t, handler, "sess-1", "tools/call", map[string]any{
			"name": "k8s_list_resources",
			"arguments": map[string]any{
				"clusterId": cid, "gvr": "v1/events", "limit": 1, "cursor": cursor,
				"fieldSelector": "metadata.namespace=default",
			},
		})
		result, _ := body["result"].(map[string]any)
		page, _ := result["structuredContent"].(map[string]any)
		items, _ := page["items"].([]any)
		if len(items) != 1 || page["total"] != float64(2) {
			t.Fatalf("unexpected page: %v", body)
		}
		row, _ := items[0].(map[string]any)
		cursor, _ = page["nextCursor"].(string)
		if row["name"] != expected || (cursor == "") != (i == 1) {
			t.Fatalf("wrong resource or cursor on page %d: %v", i, page)
		}
	}
}

func TestK8sMCPToolsAllowlistAndReadOnlySecretMasking(t *testing.T) {
	state := &mockK8sState{
		cmData:   map[string]any{"env": "staging"},
		replicas: 2,
	}
	mcpSrv, _, gate, bus, cid := setupK8sMCPTestEnv(t, state)
	handler := mcpSrv.Handler()

	evCh, unsub := bus.Subscribe(32)
	defer unsub()

	// 1. Verify all 16 K8s tools + 3 built-in tools are registered.
	code, listResp := invokeMCP(t, handler, "sess-1", "tools/list", map[string]any{})
	if code != http.StatusOK {
		t.Fatalf("tools/list failed: code=%d resp=%v", code, listResp)
	}
	rawList, _ := json.Marshal(listResp)
	listStr := string(rawList)
	expectedTools := []string{
		"navis_workspace_info", "navis_list_outputs", "navis_read_context",
		"k8s_list_clusters", "k8s_list_resources", "k8s_get_resource",
		"k8s_get_pod_logs", "k8s_get_events", "k8s_explain_crd", "k8s_get_metrics",
		"k8s_apply_yaml_diff", "k8s_scale", "k8s_rollout_restart", "k8s_cordon", "k8s_helm_upgrade",
		"k8s_delete_resource", "k8s_drain_node", "k8s_exec_command", "k8s_helm_uninstall",
	}
	for _, name := range expectedTools {
		if !strings.Contains(listStr, `"`+name+`"`) {
			t.Fatalf("missing expected MCP tool %q in tools/list: %s", name, listStr)
		}
	}

	// 2. k8s_list_clusters returns discovered cluster.
	code, clResp := invokeMCP(t, handler, "sess-1", "tools/call", map[string]any{
		"name":      "k8s_list_clusters",
		"arguments": map[string]any{},
	})
	clRaw, _ := json.Marshal(clResp)
	if code != http.StatusOK || !strings.Contains(string(clRaw), cid) {
		t.Fatalf("k8s_list_clusters failed: code=%d body=%s", code, clRaw)
	}

	// 3. k8s_get_resource masks Secret .data and .stringData by default.
	_, secMasked := invokeMCP(t, handler, "sess-1", "tools/call", map[string]any{
		"name": "k8s_get_resource",
		"arguments": map[string]any{
			"clusterId": cid,
			"gvr":       "v1/secrets",
			"namespace": "default",
			"name":      "db-creds",
		},
	})
	maskedRaw, _ := json.Marshal(secMasked)
	if strings.Contains(string(maskedRaw), "c3VwZXItc2VjcmV0") || strings.Contains(string(maskedRaw), "raw-secret-token") {
		t.Fatalf("k8s_get_resource leaked secret payload by default: %s", maskedRaw)
	}
	if !strings.Contains(string(maskedRaw), "[REDACTED]") {
		t.Fatalf("expected [REDACTED] in masked secret output: %s", maskedRaw)
	}
	if strings.Contains(string(maskedRaw), "last-applied-configuration") {
		t.Fatalf("k8s_get_resource leaked last-applied-configuration in masked Secret output: %s", maskedRaw)
	}

	_, listSecResp := invokeMCP(t, handler, "sess-1", "tools/call", map[string]any{
		"name": "k8s_list_resources",
		"arguments": map[string]any{
			"clusterId": cid,
			"gvr":       "v1/secrets",
		},
	})
	listSecRaw, _ := json.Marshal(listSecResp)
	if strings.Contains(string(listSecRaw), "last-applied-configuration") || strings.Contains(string(listSecRaw), "c3VwZXItc2VjcmV0") {
		t.Fatalf("k8s_list_resources leaked secret or last-applied-configuration: %s", listSecRaw)
	}

	if !strings.Contains(string(listSecRaw), "db-creds") || strings.Contains(string(listSecRaw), "safe/ann") {
		t.Fatalf("expected a summary without annotations: %s", listSecRaw)
	}
	_, full := invokeMCP(t, handler, "sess-1", "tools/call", map[string]any{
		"name":      "k8s_list_resources",
		"arguments": map[string]any{"clusterId": cid, "gvr": "v1/secrets", "detail": "full"},
	})
	fullRaw, _ := json.Marshal(full)
	if !strings.Contains(string(fullRaw), "safe/ann") || strings.Contains(string(fullRaw), "last-applied-configuration") || strings.Contains(string(fullRaw), "c3VwZXItc2VjcmV0") {
		t.Fatalf("expected sanitized full list: %s", fullRaw)
	}

	// 4. k8s_get_resource with includeSecretValues=true blocks for HITL approval via k8s_read_secret_values.
	secCh := make(chan map[string]any, 1)
	go func() {
		_, body := invokeMCP(t, handler, "sess-1", "tools/call", map[string]any{
			"name": "k8s_get_resource",
			"arguments": map[string]any{
				"clusterId":           cid,
				"gvr":                 "v1/secrets",
				"namespace":           "default",
				"name":                "db-creds",
				"includeSecretValues": true,
			},
		})
		secCh <- body
	}()

	var aprID string
	deadline := time.After(4 * time.Second)
	for aprID == "" {
		select {
		case ev := <-evCh:
			if ev.Type == eventbus.EventApprovalRequested {
				b, _ := json.Marshal(ev.Payload)
				var m map[string]any
				_ = json.Unmarshal(b, &m)
				if m["toolName"] != "k8s_read_secret_values" || m["riskLevel"] != policy.RiskMutating {
					t.Fatalf("expected k8s_read_secret_values RiskMutating approval, got %v", m)
				}
				aprID, _ = m["id"].(string)
			}
		case <-deadline:
			t.Fatal("timed out waiting for k8s_read_secret_values approval.requested")
		}
	}
	if _, err := gate.Decide(context.Background(), aprID, policy.DecisionAllow, "approved reveal"); err != nil {
		t.Fatalf("gate.Decide allow: %v", err)
	}
	secRevealed := <-secCh
	revRaw, _ := json.Marshal(secRevealed)
	if !strings.Contains(string(revRaw), "c3VwZXItc2VjcmV0") || !strings.Contains(string(revRaw), "raw-secret-token") {
		t.Fatalf("expected unmasked secret values when includeSecretValues=true is approved: %s", revRaw)
	}

	// 4b. When HITL approval is denied, unmasked secret values MUST NOT be returned.
	denyCh := make(chan map[string]any, 1)
	go func() {
		_, body := invokeMCP(t, handler, "sess-secret-deny", "tools/call", map[string]any{
			"name": "k8s_get_resource",
			"arguments": map[string]any{
				"clusterId":           cid,
				"gvr":                 "v1/secrets",
				"namespace":           "default",
				"name":                "db-creds",
				"includeSecretValues": true,
			},
		})
		denyCh <- body
	}()

	var denyAprID string
	denyDeadline := time.After(4 * time.Second)
	for denyAprID == "" {
		select {
		case ev := <-evCh:
			if ev.Type == eventbus.EventApprovalRequested {
				b, _ := json.Marshal(ev.Payload)
				var m map[string]any
				_ = json.Unmarshal(b, &m)
				if m["toolName"] == "k8s_read_secret_values" {
					denyAprID, _ = m["id"].(string)
				}
			}
		case <-denyDeadline:
			t.Fatal("timed out waiting for second k8s_read_secret_values approval.requested")
		}
	}
	if _, err := gate.Decide(context.Background(), denyAprID, policy.DecisionDeny, "nope"); err != nil {
		t.Fatalf("gate.Decide deny: %v", err)
	}
	deniedResp := <-denyCh
	deniedRaw, _ := json.Marshal(deniedResp)
	if strings.Contains(string(deniedRaw), "c3VwZXItc2VjcmV0") || strings.Contains(string(deniedRaw), "raw-secret-token") {
		t.Fatalf("denied k8s_read_secret_values leaked secret payload: %s", deniedRaw)
	}
	if !strings.Contains(string(deniedRaw), "denied") {
		t.Fatalf("expected denial error on rejected k8s_read_secret_values, got: %s", deniedRaw)
	}

	// 5. k8s_get_events filters Warning events, k8s_explain_crd lists CRDs, k8s_get_metrics gracefully returns none.
	_, evResp := invokeMCP(t, handler, "sess-1", "tools/call", map[string]any{
		"name":      "k8s_get_events",
		"arguments": map[string]any{"clusterId": cid, "onlyWarning": true},
	})
	evRaw, _ := json.Marshal(evResp)
	if !strings.Contains(string(evRaw), "ev-warn") || strings.Contains(string(evRaw), "ev-norm") {
		t.Fatalf("k8s_get_events onlyWarning filter mismatch: %s", evRaw)
	}

	_, crdResp := invokeMCP(t, handler, "sess-1", "tools/call", map[string]any{
		"name":      "k8s_explain_crd",
		"arguments": map[string]any{"clusterId": cid, "kind": "Certificate"},
	})
	crdRaw, _ := json.Marshal(crdResp)
	if !strings.Contains(string(crdRaw), "certificates.cert-manager.io") {
		t.Fatalf("k8s_explain_crd failed: %s", crdRaw)
	}

	_, metResp := invokeMCP(t, handler, "sess-1", "tools/call", map[string]any{
		"name":      "k8s_get_metrics",
		"arguments": map[string]any{"clusterId": cid, "scope": "cluster"},
	})
	metRaw, _ := json.Marshal(metResp)
	if !strings.Contains(string(metRaw), `"source":"none"`) {
		t.Fatalf("k8s_get_metrics expected source=none fallback: %s", metRaw)
	}
}

func TestK8sMCPApplyDiffPersistsApprovalAndDeleteRejectsAllowAlways(t *testing.T) {
	state := &mockK8sState{
		cmData:   map[string]any{"env": "staging"},
		replicas: 2,
	}
	mcpSrv, st, gate, bus, cid := setupK8sMCPTestEnv(t, state)
	handler := mcpSrv.Handler()

	evCh, unsub := bus.Subscribe(32)
	defer unsub()

	waitApproval := func() map[string]any {
		deadline := time.After(4 * time.Second)
		for {
			select {
			case ev := <-evCh:
				if ev.Type == eventbus.EventApprovalRequested {
					b, _ := json.Marshal(ev.Payload)
					var m map[string]any
					_ = json.Unmarshal(b, &m)
					return m
				}
			case <-deadline:
				t.Fatal("timed out waiting for approval.requested")
			}
		}
	}

	// 1. k8s_apply_yaml_diff computes SSA Dry-Run diff, persists title/diff_preview/cluster_id, blocks, then applies.
	applyCh := make(chan map[string]any, 1)
	go func() {
		_, body := invokeMCP(t, handler, "sess-k8s-hitl", "tools/call", map[string]any{
			"name": "k8s_apply_yaml_diff",
			"arguments": map[string]any{
				"clusterId": cid,
				"namespace": "default",
				"yaml": `apiVersion: v1
kind: ConfigMap
metadata:
  name: app-cfg
  namespace: default
data:
  env: production
`,
			},
		})
		applyCh <- body
	}()

	aprPayload := waitApproval()
	aprID, _ := aprPayload["id"].(string)
	if aprID == "" {
		t.Fatalf("expected approval ID in event payload: %v", aprPayload)
	}

	// Verify persisted SQLite row carries title, diff_preview, and cluster_id.
	savedApr, err := st.GetApproval(context.Background(), aprID)
	if err != nil {
		t.Fatalf("GetApproval(%s): %v", aprID, err)
	}
	if savedApr.Title == "" || savedApr.ClusterID != cid || !strings.Contains(savedApr.DiffPreview, "production") {
		t.Fatalf("unexpected persisted approval metadata: %+v", savedApr)
	}

	if _, err := gate.Decide(context.Background(), aprID, policy.DecisionAllow, "looks good"); err != nil {
		t.Fatalf("gate.Decide allow: %v", err)
	}

	applyResp := <-applyCh
	applyRaw, _ := json.Marshal(applyResp)
	if !strings.Contains(string(applyRaw), `"ok":true`) {
		t.Fatalf("expected successful k8s_apply_yaml_diff after approval: %s", applyRaw)
	}
	state.mu.Lock()
	gotEnv := state.cmData["env"]
	state.mu.Unlock()
	if gotEnv != "production" {
		t.Fatalf("expected live ConfigMap updated to production, got %v", gotEnv)
	}

	// Verify audit log persisted the tool call.
	audits, err := st.ListAuditLogs(context.Background(), "sess-k8s-hitl", 20)
	if err != nil {
		t.Fatalf("ListAuditLogs: %v", err)
	}
	foundApplyAudit := false
	for _, a := range audits {
		if a.ToolName == "k8s_apply_yaml_diff" && a.Decision == policy.DecisionAllow {
			foundApplyAudit = true
		}
	}
	if !foundApplyAudit {
		t.Fatalf("expected audit log entry for k8s_apply_yaml_diff, got: %+v", audits)
	}

	// 2. k8s_delete_resource (RiskDestructive) strictly rejects allow_always bypass.
	delCh := make(chan map[string]any, 1)
	go func() {
		_, body := invokeMCP(t, handler, "sess-k8s-hitl", "tools/call", map[string]any{
			"name": "k8s_delete_resource",
			"arguments": map[string]any{
				"clusterId": cid,
				"gvr":       "v1/configmaps",
				"namespace": "default",
				"name":      "app-cfg",
			},
		})
		delCh <- body
	}()

	delApr := waitApproval()
	delAprID, _ := delApr["id"].(string)
	if _, err := gate.Decide(context.Background(), delAprID, policy.DecisionAllowAlways, "try bypass"); err == nil {
		t.Fatal("expected ErrAllowAlwaysDisallowed for RiskDestructive k8s_delete_resource")
	}

	// Single allow decision succeeds.
	if _, err := gate.Decide(context.Background(), delAprID, policy.DecisionAllow, "explicit allow"); err != nil {
		t.Fatalf("gate.Decide allow on delete: %v", err)
	}
	delResp := <-delCh
	delRaw, _ := json.Marshal(delResp)
	if !strings.Contains(string(delRaw), `"ok":true`) {
		t.Fatalf("expected k8s_delete_resource success after allow, got: %s", delRaw)
	}
	state.mu.Lock()
	deleted := state.deletedCM
	state.mu.Unlock()
	if !deleted {
		t.Fatal("expected mock ConfigMap to be deleted")
	}
}

func TestK8sMCPSecretAuditSanitizationAndHelmSSRFGuard(t *testing.T) {
	state := &mockK8sState{cmData: map[string]any{"env": "dev"}, replicas: 1}
	mcpSrv, st, gate, bus, cid := setupK8sMCPTestEnv(t, state)
	handler := mcpSrv.Handler()

	evCh, unsub := bus.Subscribe(32)
	defer unsub()

	// 1. k8s_apply_yaml_diff with Secret does NOT persist raw Secret YAML into approvals.input_json or audit_logs.input_summary
	applyCh := make(chan map[string]any, 1)
	go func() {
		_, body := invokeMCP(t, handler, "sess-sec-audit", "tools/call", map[string]any{
			"name": "k8s_apply_yaml_diff",
			"arguments": map[string]any{
				"clusterId": cid,
				"namespace": "default",
				"yaml":      "apiVersion: v1\nkind: Secret\nmetadata:\n  name: app-sec\n  namespace: default\nstringData:\n  apiKey: super-secret-value-123\n",
			},
		})
		applyCh <- body
	}()

	var aprID string
	deadline := time.After(4 * time.Second)
	for aprID == "" {
		select {
		case ev := <-evCh:
			if ev.Type == eventbus.EventApprovalRequested {
				b, _ := json.Marshal(ev.Payload)
				var m map[string]any
				_ = json.Unmarshal(b, &m)
				aprID, _ = m["id"].(string)
			}
		case <-deadline:
			t.Fatal("timed out waiting for Secret apply approval")
		}
	}

	apr, err := st.GetApproval(context.Background(), aprID)
	if err != nil {
		t.Fatalf("GetApproval: %v", err)
	}
	if strings.Contains(string(apr.InputJSON), "super-secret-value-123") || strings.Contains(apr.DiffPreview, "super-secret-value-123") {
		t.Fatalf("approval leaked plaintext Secret value: input=%s diff=%s", string(apr.InputJSON), apr.DiffPreview)
	}
	if !strings.Contains(string(apr.InputJSON), `"containsSecret":true`) {
		t.Fatalf("expected sanitized input summary with containsSecret=true, got %s", string(apr.InputJSON))
	}
	if _, err := gate.Decide(context.Background(), aprID, policy.DecisionAllow, "ok"); err != nil {
		t.Fatalf("Decide: %v", err)
	}
	<-applyCh

	audits, err := st.ListAuditLogs(context.Background(), "sess-sec-audit", 10)
	if err != nil {
		t.Fatalf("ListAuditLogs: %v", err)
	}
	for _, a := range audits {
		if strings.Contains(a.InputSummary, "super-secret-value-123") {
			t.Fatalf("audit_logs.input_summary leaked plaintext Secret: %s", a.InputSummary)
		}
	}

	// 2. k8s_helm_upgrade blocks local filesystem chart paths and loopback/private/link-local repoUrls BEFORE PreviewUpgradeDiff
	for _, args := range []map[string]any{
		{"clusterId": cid, "releaseName": "r1", "namespace": "default", "chart": "/etc/passwd"},
		{"clusterId": cid, "releaseName": "r1", "namespace": "default", "chart": "../../local-chart"},
		{"clusterId": cid, "releaseName": "r1", "namespace": "default", "chart": "bitnami/nginx", "repoUrl": "http://127.0.0.1:8080/charts"},
		{"clusterId": cid, "releaseName": "r1", "namespace": "default", "chart": "bitnami/nginx", "repoUrl": "http://169.254.169.254/latest"},
		{"clusterId": cid, "releaseName": "r1", "namespace": "default", "chart": "bitnami/nginx", "repoUrl": "http://10.0.0.5/charts"},
	} {
		_, resp := invokeMCP(t, handler, "sess-ssrf", "tools/call", map[string]any{
			"name":      "k8s_helm_upgrade",
			"arguments": args,
		})
		raw, _ := json.Marshal(resp)
		if !strings.Contains(string(raw), "invalid helm") {
			t.Fatalf("expected k8s_helm_upgrade to reject untrusted input %v, got %s", args, raw)
		}
	}
}

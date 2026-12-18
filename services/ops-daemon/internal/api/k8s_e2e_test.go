package api

import (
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

	"github.com/coder/websocket"
	authv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/version"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/gateway"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/actions"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/cluster"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/helm"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/kubeconfig"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/metrics"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/stream"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/watch"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/mcp"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/policy"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/scheduler"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

type e2eK8sMockState struct {
	mu      sync.Mutex
	cmData  map[string]any
	deleted bool
	scale   int64
}

func startE2EMockK8sAPIServer(t *testing.T, state *e2eK8sMockState) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		state.mu.Lock()
		defer state.mu.Unlock()

		switch {
		case r.URL.Path == "/version":
			_ = json.NewEncoder(w).Encode(version.Info{GitVersion: "v1.31.2+k3s1"})

		case r.URL.Path == "/api":
			_ = json.NewEncoder(w).Encode(metav1.APIVersions{Versions: []string{"v1"}})

		case r.URL.Path == "/api/v1":
			_ = json.NewEncoder(w).Encode(metav1.APIResourceList{
				GroupVersion: "v1",
				APIResources: []metav1.APIResource{
					{Name: "pods", Namespaced: true, Kind: "Pod", Verbs: []string{"get", "list", "watch"}},
					{Name: "configmaps", Namespaced: true, Kind: "ConfigMap", Verbs: []string{"get", "list", "patch", "delete"}},
					{Name: "nodes", Namespaced: false, Kind: "Node", Verbs: []string{"get", "list"}},
					{Name: "namespaces", Namespaced: false, Kind: "Namespace", Verbs: []string{"get", "list"}},
					{Name: "events", Namespaced: true, Kind: "Event", Verbs: []string{"get", "list"}},
				},
			})

		case r.URL.Path == "/apis":
			_ = json.NewEncoder(w).Encode(metav1.APIGroupList{
				Groups: []metav1.APIGroup{{
					Name:             "apps",
					Versions:         []metav1.GroupVersionForDiscovery{{GroupVersion: "apps/v1", Version: "v1"}},
					PreferredVersion: metav1.GroupVersionForDiscovery{GroupVersion: "apps/v1", Version: "v1"},
				}},
			})

		case r.URL.Path == "/apis/apps/v1":
			_ = json.NewEncoder(w).Encode(metav1.APIResourceList{
				GroupVersion: "apps/v1",
				APIResources: []metav1.APIResource{
					{Name: "deployments", Namespaced: true, Kind: "Deployment", Verbs: []string{"get", "list", "patch"}},
				},
			})

		case r.URL.Path == "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews" && r.Method == http.MethodPost:
			_ = json.NewEncoder(w).Encode(authv1.SelfSubjectAccessReview{
				Status: authv1.SubjectAccessReviewStatus{Allowed: true},
			})

		case r.URL.Path == "/api/v1/namespaces":
			_ = json.NewEncoder(w).Encode(corev1.NamespaceList{
				Items: []corev1.Namespace{
					{ObjectMeta: metav1.ObjectMeta{Name: "default", UID: "ns-1"}},
					{ObjectMeta: metav1.ObjectMeta{Name: "kube-system", UID: "ns-2"}},
				},
			})

		case r.URL.Path == "/api/v1/nodes":
			_ = json.NewEncoder(w).Encode(corev1.NodeList{
				Items: []corev1.Node{{
					ObjectMeta: metav1.ObjectMeta{Name: "worker-1", UID: "node-1"},
					Status: corev1.NodeStatus{
						Conditions: []corev1.NodeCondition{{Type: corev1.NodeReady, Status: corev1.ConditionTrue}},
						NodeInfo:   corev1.NodeSystemInfo{KubeletVersion: "v1.31.2+k3s1"},
					},
				}},
			})

		case r.URL.Path == "/api/v1/pods":
			if r.URL.Query().Get("watch") == "true" {
				flusher, _ := w.(http.Flusher)
				if flusher != nil {
					flusher.Flush()
				}
				<-r.Context().Done()
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "v1",
				"kind":       "PodList",
				"metadata":   map[string]any{"resourceVersion": "42"},
				"items": []map[string]any{{
					"apiVersion": "v1",
					"kind":       "Pod",
					"metadata":   map[string]any{"name": "api-0", "namespace": "default", "uid": "pod-1"},
					"spec":       map[string]any{"containers": []map[string]any{{"name": "api", "image": "nginx:1.27"}}},
					"status":     map[string]any{"phase": "Running"},
				}},
			})

		case r.URL.Path == "/api/v1/namespaces/default/pods/api-0":
			_ = json.NewEncoder(w).Encode(corev1.Pod{
				ObjectMeta: metav1.ObjectMeta{Name: "api-0", Namespace: "default", UID: "pod-1"},
				Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "api", Image: "nginx:1.27"}}},
			})

		case r.URL.Path == "/api/v1/namespaces/default/pods/api-0/log":
			w.Header().Set("Content-Type", "text/plain")
			_, _ = fmt.Fprintln(w, "2026-12-15T01:00:00.123Z e2e-pod-log-line")

		case r.URL.Path == "/api/v1/events":
			_ = json.NewEncoder(w).Encode(corev1.EventList{Items: []corev1.Event{}})

		case r.URL.Path == "/api/v1/namespaces/default/configmaps/cfg-e2e":
			switch r.Method {
			case http.MethodGet:
				if state.deleted {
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
					"metadata":   map[string]any{"name": "cfg-e2e", "namespace": "default", "uid": "cm-e2e"},
					"data":       state.cmData,
				})
			case http.MethodPatch:
				raw, _ := io.ReadAll(r.Body)
				var incoming map[string]any
				_ = json.Unmarshal(raw, &incoming)
				dataMap, _ := incoming["data"].(map[string]any)
				if !slices.Contains(r.URL.Query()["dryRun"], "All") && dataMap != nil {
					state.cmData = dataMap
				}
				respData := state.cmData
				if dataMap != nil {
					respData = dataMap
				}
				_ = json.NewEncoder(w).Encode(map[string]any{
					"apiVersion": "v1",
					"kind":       "ConfigMap",
					"metadata":   map[string]any{"name": "cfg-e2e", "namespace": "default", "uid": "cm-e2e"},
					"data":       respData,
				})
			case http.MethodDelete:
				state.deleted = true
				_ = json.NewEncoder(w).Encode(map[string]any{"apiVersion": "v1", "kind": "Status", "status": "Success"})
			}

		case r.URL.Path == "/apis/apps/v1/namespaces/default/deployments/web/scale":
			if r.Method == http.MethodGet {
				_ = json.NewEncoder(w).Encode(map[string]any{
					"apiVersion": "autoscaling/v1",
					"kind":       "Scale",
					"metadata":   map[string]any{"name": "web", "namespace": "default"},
					"spec":       map[string]any{"replicas": state.scale},
				})
				return
			}
			if r.Method == http.MethodPut {
				var body map[string]any
				_ = json.NewDecoder(r.Body).Decode(&body)
				if spec, ok := body["spec"].(map[string]any); ok {
					if rf, ok := spec["replicas"].(float64); ok {
						state.scale = int64(rf)
					}
				}
				_ = json.NewEncoder(w).Encode(body)
				return
			}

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

func setupK8sE2EServer(t *testing.T, state *e2eK8sMockState) (*Server, *httptest.Server, *httptest.Server, *store.Store, string, string) {
	t.Helper()
	ctx := context.Background()
	tmp := t.TempDir()
	wsDir := filepath.Join(tmp, "workspace")
	if err := os.MkdirAll(wsDir, 0o755); err != nil {
		t.Fatal(err)
	}

	st, err := store.Open(filepath.Join(tmp, "ops.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	const token = "e2e-master-bearer-token-256bit"
	bus := eventbus.New()
	gw, err := gateway.New(ctx, st, bus)
	if err != nil {
		t.Fatalf("gateway.New: %v", err)
	}
	gate := policy.NewApprovalGate(st, bus, 5*time.Second)

	k8sMock := startE2EMockK8sAPIServer(t, state)
	homeDir := filepath.Join(tmp, "home")
	kubeDir := filepath.Join(homeDir, ".kube")
	if err := os.MkdirAll(kubeDir, 0o755); err != nil {
		t.Fatal(err)
	}
	cfgPath := filepath.Join(kubeDir, "config")
	kubeYAML := fmt.Sprintf(`apiVersion: v1
kind: Config
clusters:
- name: e2e-c
  cluster:
    server: %s
users:
- name: e2e-u
  user:
    token: tok
contexts:
- name: e2e-ctx
  context:
    cluster: e2e-c
    user: e2e-u
current-context: e2e-ctx
`, k8sMock.URL)
	if err := os.WriteFile(cfgPath, []byte(kubeYAML), 0o600); err != nil {
		t.Fatal(err)
	}

	kc := kubeconfig.NewManager(st, bus, kubeconfig.Options{
		HomeDir:             homeDir,
		DataDir:             filepath.Join(tmp, "data"),
		DisableEnvDiscovery: true,
	})
	if err := kc.Start(ctx); err != nil {
		t.Fatalf("kc.Start: %v", err)
	}
	t.Cleanup(func() { _ = kc.Close() })

	clMgr := cluster.NewManager(st, kc, bus, cluster.Options{})
	if err := clMgr.Start(ctx); err != nil {
		t.Fatalf("clMgr.Start: %v", err)
	}
	t.Cleanup(func() { _ = clMgr.Close() })

	crdReg := watch.NewCRDRegistry(clMgr, watch.CRDOptions{})
	t.Cleanup(func() { _ = crdReg.Close() })
	mux := watch.NewMultiplexer(clMgr, crdReg, watch.Options{})
	t.Cleanup(func() { _ = mux.Close() })
	logs := stream.NewLogStreamer(clMgr)
	execMgr := stream.NewExecManager(clMgr)
	t.Cleanup(execMgr.CloseAll)
	pfMgr := stream.NewPortForwardManager(clMgr, bus)
	t.Cleanup(pfMgr.CloseAll)
	wsHub := stream.NewWSHub(clMgr, mux, logs, execMgr)
	t.Cleanup(wsHub.Close)
	mut := actions.NewMutator(clMgr)
	app := actions.NewApplier(clMgr)
	hc := helm.NewClient(clMgr)
	met := metrics.NewProvider(clMgr)

	mcpSrv := mcp.New("0.2.0-e2e", token, wsDir, st, gate, mcp.WithK8s(mcp.K8sServices{
		Clusters: clMgr,
		Watcher:  mux,
		CRDs:     crdReg,
		Logs:     logs,
		Exec:     execMgr,
		Mutator:  mut,
		Applier:  app,
		Helm:     hc,
		Metrics:  met,
	}))
	sched := scheduler.New(st, bus, time.Second)
	srv := New(token, st, bus, gw, gate, mcpSrv, sched, WithK8s(K8sDeps{
		Kubeconfig:   kc,
		Clusters:     clMgr,
		CRDs:         crdReg,
		Multiplexer:  mux,
		Logs:         logs,
		Exec:         execMgr,
		PortForwards: pfMgr,
		WSHub:        wsHub,
		Mutator:      mut,
		Applier:      app,
		Helm:         hc,
		Metrics:      met,
	}))

	ctrlTS := httptest.NewServer(srv.ControlHandler())
	t.Cleanup(ctrlTS.Close)
	srv.SetControlAddr(strings.TrimPrefix(ctrlTS.URL, "http://"))
	gwTS := httptest.NewServer(srv.GatewayHandler())
	t.Cleanup(gwTS.Close)

	cid := kubeconfig.ComputeClusterID(cfgPath, "e2e-ctx")
	return srv, ctrlTS, gwTS, st, token, cid
}

func doAuthJSON(t *testing.T, method, urlStr, token string, body any) (int, []byte) {
	t.Helper()
	var r io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		r = strings.NewReader(string(b))
	}
	req, err := http.NewRequest(method, urlStr, r)
	if err != nil {
		t.Fatal(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, urlStr, err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, raw
}

func TestK8sGatewayIsolationAndLeaseTokenMCP(t *testing.T) {
	state := &e2eK8sMockState{cmData: map[string]any{"k": "v1"}, scale: 1}
	_, ctrlTS, gwTS, st, token, cid := setupK8sE2EServer(t, state)

	// 1. GatewayHandler strictly returns 404 for ALL /api/k8s/* routes and /ws/k8s.
	isolatedRoutes := []struct {
		method string
		path   string
	}{
		{http.MethodGet, "/api/k8s/clusters"},
		{http.MethodPost, "/api/k8s/clusters/" + cid + "/connect"},
		{http.MethodPost, "/api/k8s/clusters/" + cid + "/disconnect"},
		{http.MethodPut, "/api/k8s/clusters/" + cid + "/prefs"},
		{http.MethodGet, "/api/k8s/sources"},
		{http.MethodPost, "/api/k8s/sources"},
		{http.MethodPost, "/api/k8s/sources/import"},
		{http.MethodDelete, "/api/k8s/sources/src-1"},
		{http.MethodPost, "/api/k8s/sources/rescan"},
		{http.MethodPost, "/api/k8s/stream-leases"},
		{http.MethodPost, "/api/k8s/reestablish"},
		{http.MethodGet, "/api/k8s/clusters/" + cid + "/overview"},
		{http.MethodGet, "/api/k8s/clusters/" + cid + "/capabilities"},
		{http.MethodGet, "/api/k8s/clusters/" + cid + "/namespaces"},
		{http.MethodPost, "/api/k8s/clusters/" + cid + "/resources/list"},
		{http.MethodPost, "/api/k8s/clusters/" + cid + "/resources/get"},
		{http.MethodPost, "/api/k8s/clusters/" + cid + "/pods/default/api-0/logs"},
		{http.MethodPost, "/api/k8s/clusters/" + cid + "/ssa-diff"},
		{http.MethodPost, "/api/k8s/clusters/" + cid + "/apply"},
		{http.MethodPost, "/api/k8s/clusters/" + cid + "/actions"},
		{http.MethodGet, "/api/k8s/port-forwards"},
		{http.MethodPost, "/api/k8s/port-forwards"},
		{http.MethodDelete, "/api/k8s/port-forwards/pf-1"},
		{http.MethodGet, "/api/k8s/clusters/" + cid + "/helm/releases"},
		{http.MethodGet, "/api/k8s/clusters/" + cid + "/helm/charts"},
		{http.MethodPost, "/api/k8s/clusters/" + cid + "/metrics"},
		{http.MethodPost, "/api/mcp-leases"},
		{http.MethodDelete, "/api/mcp-leases/tok-1"},
		{http.MethodGet, "/ws/k8s"},
	}
	for _, tc := range isolatedRoutes {
		code, _ := doAuthJSON(t, tc.method, gwTS.URL+tc.path, token, nil)
		if code != http.StatusNotFound {
			t.Fatalf("GatewayHandler %s %s expected 404, got %d", tc.method, tc.path, code)
		}
	}

	// 2. ControlHandler rejects unauthenticated /api/k8s/* with 401.
	unauthCode, _ := doAuthJSON(t, http.MethodGet, ctrlTS.URL+"/api/k8s/clusters", "", nil)
	if unauthCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 on unauthenticated /api/k8s/clusters, got %d", unauthCode)
	}

	// 3. Issue a Gateway Lease Token via POST /api/leases and verify /mcp on GatewayHandler works with it!
	if err := st.UpsertProfile(context.Background(), store.ModelProfile{
		ID:         "lease-prof",
		Name:       "Lease Test Profile",
		Track:      store.TrackAPIKey,
		Provider:   "anthropic",
		Protocol:   store.ProtocolAnthropic,
		BaseURL:    "https://api.anthropic.com",
		Model:      "claude-sonnet-4-6",
		AuthHeader: store.AuthXAPIKey,
		APIKey:     "sk-ant-test-only",
		Enabled:    true,
	}); err != nil {
		t.Fatalf("UpsertProfile: %v", err)
	}
	if err := st.RegisterSessionIdentity(context.Background(), "sess-vm-k8s", t.TempDir(), false); err != nil {
		t.Fatalf("RegisterSessionIdentity: %v", err)
	}
	leaseCode, leaseRaw := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/leases", token, map[string]any{
		"profileId": "lease-prof",
		"sessionId": "sess-vm-k8s",
	})
	if leaseCode != http.StatusOK {
		t.Fatalf("POST /api/leases failed: %d %s", leaseCode, leaseRaw)
	}
	var leaseResp struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(leaseRaw, &leaseResp)
	if leaseResp.Token == "" {
		t.Fatalf("empty lease token: %s", leaseRaw)
	}

	mcpCode, mcpBody := callMCPTool(t, gwTS.URL+"/mcp", leaseResp.Token, "", "k8s_list_clusters", map[string]any{})
	mcpRaw, _ := json.Marshal(mcpBody)
	if mcpCode != http.StatusOK || !strings.Contains(string(mcpRaw), cid) {
		t.Fatalf("GatewayHandler /mcp via Lease Token failed (code=%d): %s", mcpCode, mcpRaw)
	}

	// Revoking lease token invalidates /mcp access for that lease token.
	revCode, _ := doAuthJSON(t, http.MethodDelete, ctrlTS.URL+"/api/leases/"+leaseResp.Token, token, nil)
	if revCode != http.StatusOK {
		t.Fatalf("DELETE /api/leases failed: %d", revCode)
	}
	revMCPCode, _ := callMCPMethod(t, gwTS.URL+"/mcp", leaseResp.Token, "", "tools/list", map[string]any{})
	if revMCPCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 after lease revocation, got %d", revMCPCode)
	}
}

func TestK8sRESTEndpointsAndWSStreamLeaseAuth(t *testing.T) {
	state := &e2eK8sMockState{cmData: map[string]any{"mode": "dev"}, scale: 1}
	_, ctrlTS, _, _, token, cid := setupK8sE2EServer(t, state)

	// 1. Clusters & Connect & Prefs
	code, raw := doAuthJSON(t, http.MethodGet, ctrlTS.URL+"/api/k8s/clusters", token, nil)
	if code != http.StatusOK || !strings.Contains(string(raw), cid) {
		t.Fatalf("GET /api/k8s/clusters: code=%d body=%s", code, raw)
	}

	code, raw = doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/k8s/clusters/"+cid+"/connect", token, nil)
	if code != http.StatusOK || !strings.Contains(string(raw), `"access_granted"`) {
		t.Fatalf("POST connect: code=%d body=%s", code, raw)
	}

	code, raw = doAuthJSON(t, http.MethodPut, ctrlTS.URL+"/api/k8s/clusters/"+cid+"/prefs", token, map[string]any{
		"alias":  "Prod E2E",
		"pinned": true,
	})
	if code != http.StatusOK || !strings.Contains(string(raw), "Prod E2E") {
		t.Fatalf("PUT prefs: code=%d body=%s", code, raw)
	}

	// 2. Overview, Capabilities, Namespaces, Resources, SSA-Diff, Apply, Actions, Metrics, Helm Charts
	code, raw = doAuthJSON(t, http.MethodGet, ctrlTS.URL+"/api/k8s/clusters/"+cid+"/overview", token, nil)
	if code != http.StatusOK || !strings.Contains(string(raw), `"nodesReady":1`) {
		t.Fatalf("GET overview: code=%d body=%s", code, raw)
	}

	code, raw = doAuthJSON(t, http.MethodGet, ctrlTS.URL+"/api/k8s/clusters/"+cid+"/capabilities?forceRefresh=true", token, nil)
	if code != http.StatusOK || !strings.Contains(string(raw), `"v1/pods"`) {
		t.Fatalf("GET capabilities: code=%d body=%s", code, raw)
	}

	code, raw = doAuthJSON(t, http.MethodGet, ctrlTS.URL+"/api/k8s/clusters/"+cid+"/namespaces", token, nil)
	if code != http.StatusOK || !strings.Contains(string(raw), `"kube-system"`) {
		t.Fatalf("GET namespaces: code=%d body=%s", code, raw)
	}

	code, raw = doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/k8s/clusters/"+cid+"/resources/list", token, map[string]any{
		"gvr": "v1/pods",
	})
	if code != http.StatusOK || !strings.Contains(string(raw), "api-0") {
		t.Fatalf("POST resources/list: code=%d body=%s", code, raw)
	}

	code, raw = doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/k8s/clusters/"+cid+"/resources/get", token, map[string]any{
		"gvr":       "v1/configmaps",
		"namespace": "default",
		"name":      "cfg-e2e",
	})
	if code != http.StatusOK || !strings.Contains(string(raw), "cfg-e2e") {
		t.Fatalf("POST resources/get: code=%d body=%s", code, raw)
	}

	code, raw = doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/k8s/clusters/"+cid+"/pods/default/api-0/logs", token, map[string]any{
		"tailLines": 50,
	})
	if code != http.StatusOK || !strings.Contains(string(raw), "e2e-pod-log-line") {
		t.Fatalf("POST pods/logs: code=%d body=%s", code, raw)
	}

	manifest := "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: cfg-e2e\n  namespace: default\ndata:\n  mode: prod\n"
	code, raw = doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/k8s/clusters/"+cid+"/ssa-diff", token, map[string]any{
		"yaml": manifest,
	})
	if code != http.StatusOK || !strings.Contains(string(raw), "prod") {
		t.Fatalf("POST ssa-diff: code=%d body=%s", code, raw)
	}

	code, raw = doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/k8s/clusters/"+cid+"/apply", token, map[string]any{
		"yaml": manifest,
	})
	if code != http.StatusOK || !strings.Contains(string(raw), `"ok":true`) {
		t.Fatalf("POST apply: code=%d body=%s", code, raw)
	}

	code, raw = doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/k8s/clusters/"+cid+"/actions", token, map[string]any{
		"action":    "scale",
		"gvr":       "apps/v1/deployments",
		"namespace": "default",
		"name":      "web",
		"replicas":  3,
	})
	if code != http.StatusOK || !strings.Contains(string(raw), `"ok":true`) {
		t.Fatalf("POST actions: code=%d body=%s", code, raw)
	}

	code, _ = doAuthJSON(t, http.MethodGet, ctrlTS.URL+"/api/k8s/port-forwards", token, nil)
	if code != http.StatusOK {
		t.Fatalf("GET port-forwards expected 200, got %d", code)
	}
	code, _ = doAuthJSON(t, http.MethodGet, ctrlTS.URL+"/api/k8s/clusters/"+cid+"/helm/charts", token, nil)
	if code != http.StatusOK {
		t.Fatalf("GET helm/charts expected 200, got %d", code)
	}
	code, _ = doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/k8s/clusters/"+cid+"/metrics", token, map[string]any{"scope": "cluster"})
	if code != http.StatusOK {
		t.Fatalf("POST metrics expected 200, got %d", code)
	}
	code, _ = doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/k8s/reestablish", token, map[string]any{})
	if code != http.StatusOK {
		t.Fatalf("POST reestablish expected 200, got %d", code)
	}

	// 3. Stream lease + /ws/k8s auth enforcement (reject master token & invalid token; accept streamToken)
	code, leaseRaw := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/k8s/stream-leases", token, map[string]any{"clusterId": cid})
	if code != http.StatusOK {
		t.Fatalf("POST stream-leases: code=%d body=%s", code, leaseRaw)
	}
	var lease types.StreamLease
	if err := json.Unmarshal(leaseRaw, &lease); err != nil {
		t.Fatalf("decode stream lease: %v", err)
	}
	if lease.StreamToken == "" || lease.ExpiresAt == "" || !strings.HasSuffix(lease.WSURL, "/ws/k8s") {
		t.Fatalf("unexpected stream lease payload: %+v", lease)
	}

	wsBase := "ws" + strings.TrimPrefix(ctrlTS.URL, "http") + "/ws/k8s"
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// Reject master token on /ws/k8s
	if _, resp, err := websocket.Dial(ctx, wsBase+"?token="+token, nil); err == nil || (resp != nil && resp.StatusCode != http.StatusUnauthorized) {
		t.Fatalf("expected /ws/k8s to reject master token with 401, err=%v resp=%v", err, resp)
	}
	// Reject invalid token on /ws/k8s
	if _, resp, err := websocket.Dial(ctx, wsBase+"?token=invalid-token", nil); err == nil || (resp != nil && resp.StatusCode != http.StatusUnauthorized) {
		t.Fatalf("expected /ws/k8s to reject invalid token with 401, err=%v resp=%v", err, resp)
	}

	// Accept valid streamToken and receive watch.snapshot for v1/pods
	conn, _, err := websocket.Dial(ctx, lease.WSURL+"?token="+lease.StreamToken, nil)
	if err != nil {
		t.Fatalf("websocket.Dial with streamToken failed: %v", err)
	}
	defer conn.CloseNow()

	subFrame, _ := json.Marshal(types.WsClientFrame{
		Op:        "sub.watch",
		ReqID:     "w-1",
		ClusterID: cid,
		GVR:       "v1/pods",
	})
	if err := conn.Write(ctx, websocket.MessageText, subFrame); err != nil {
		t.Fatalf("write sub.watch: %v", err)
	}
	_, msgBytes, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read watch.snapshot: %v", err)
	}
	var srvFrame types.WsServerFrame
	if err := json.Unmarshal(msgBytes, &srvFrame); err != nil {
		t.Fatalf("unmarshal WsServerFrame: %v", err)
	}
	if srvFrame.Op != "watch.snapshot" || srvFrame.ReqID != "w-1" || len(srvFrame.Items) != 1 || srvFrame.Items[0].Name != "api-0" {
		t.Fatalf("unexpected watch.snapshot frame: %+v", srvFrame)
	}
}

func TestK8sE2EHITLApplyDiffAndDeleteRejectsAllowAlways(t *testing.T) {
	state := &e2eK8sMockState{cmData: map[string]any{"mode": "dev"}, scale: 1}
	_, ctrlTS, gwTS, st, token, cid := setupK8sE2EServer(t, state)

	// Connect WS event bus to catch approval.requested events.
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	wsConn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(ctrlTS.URL, "http")+"/ws?token="+token, nil)
	if err != nil {
		t.Fatalf("dial /ws: %v", err)
	}
	defer wsConn.CloseNow()

	wsEvents := make(chan eventbus.Event, 16)
	go func() {
		for {
			_, data, err := wsConn.Read(ctx)
			if err != nil {
				return
			}
			var ev eventbus.Event
			if json.Unmarshal(data, &ev) == nil {
				wsEvents <- ev
			}
		}
	}()

	// Issue a Lease Token for /mcp on GatewayHandler.
	if err := st.UpsertProfile(ctx, store.ModelProfile{
		ID:         "e2e-prof",
		Name:       "E2E Prof",
		Track:      store.TrackAPIKey,
		Provider:   "anthropic",
		Protocol:   store.ProtocolAnthropic,
		BaseURL:    "https://api.anthropic.com",
		Model:      "claude-sonnet-4-6",
		AuthHeader: store.AuthXAPIKey,
		APIKey:     "sk-ant-test",
		Enabled:    true,
	}); err != nil {
		t.Fatal(err)
	}
	if err := st.RegisterSessionIdentity(ctx, "sess-e2e-k8s", t.TempDir(), false); err != nil {
		t.Fatalf("RegisterSessionIdentity: %v", err)
	}
	_, leaseRaw := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/leases", token, map[string]any{
		"profileId": "e2e-prof",
		"sessionId": "sess-e2e-k8s",
	})
	var leaseResp struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(leaseRaw, &leaseResp)

	waitApproval := func() map[string]any {
		for {
			select {
			case ev := <-wsEvents:
				if ev.Type == eventbus.EventApprovalRequested {
					m, _ := ev.Payload.(map[string]any)
					return m
				}
			case <-ctx.Done():
				t.Fatal("timed out waiting for approval.requested")
			}
		}
	}

	// 1. Call k8s_apply_yaml_diff via GatewayHandler /mcp with Lease Token.
	applyCh := make(chan map[string]any, 1)
	go func() {
		_, body := callMCPTool(t, gwTS.URL+"/mcp", leaseResp.Token, "sess-e2e-k8s", "k8s_apply_yaml_diff", map[string]any{
			"clusterId": cid,
			"yaml": `apiVersion: v1
kind: ConfigMap
metadata:
  name: cfg-e2e
  namespace: default
data:
  mode: staging
`,
		})
		applyCh <- body
	}()

	apr := waitApproval()
	aprID, _ := apr["id"].(string)
	if apr["clusterId"] != cid || apr["title"] == "" || !strings.Contains(fmt.Sprint(apr["diffPreview"]), "staging") {
		t.Fatalf("expected title/diffPreview/clusterId on approval.requested, got: %+v", apr)
	}
	// Verify SQLite persistence.
	dbApr, err := st.GetApproval(ctx, aprID)
	if err != nil || dbApr.Title == "" || dbApr.ClusterID != cid || !strings.Contains(dbApr.DiffPreview, "staging") {
		t.Fatalf("SQLite approval row missing fields: err=%v row=%+v", err, dbApr)
	}

	decideCode, _ := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/approvals/"+aprID+"/decide", token, map[string]any{
		"decision": "allow",
		"note":     "approved",
	})
	if decideCode != http.StatusOK {
		t.Fatalf("decide allow failed: %d", decideCode)
	}
	applyBody := <-applyCh
	applyRaw, _ := json.Marshal(applyBody)
	if !strings.Contains(string(applyRaw), `"ok":true`) {
		t.Fatalf("k8s_apply_yaml_diff failed: %s", applyRaw)
	}

	// 2. Call k8s_delete_resource via GatewayHandler /mcp -> allow_always must be rejected with 400!
	delCh := make(chan map[string]any, 1)
	go func() {
		_, body := callMCPTool(t, gwTS.URL+"/mcp", leaseResp.Token, "sess-e2e-k8s", "k8s_delete_resource", map[string]any{
			"clusterId": cid,
			"gvr":       "v1/configmaps",
			"namespace": "default",
			"name":      "cfg-e2e",
		})
		delCh <- body
	}()

	delApr := waitApproval()
	delAprID, _ := delApr["id"].(string)
	bypassCode, bypassRaw := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/approvals/"+delAprID+"/decide", token, map[string]any{
		"decision": "allow_always",
	})
	if bypassCode != http.StatusBadRequest || !strings.Contains(string(bypassRaw), "destructive") {
		t.Fatalf("expected 400 rejecting allow_always for destructive tool, got code=%d body=%s", bypassCode, bypassRaw)
	}

	// Explicit allow unblocks deletion.
	okCode, _ := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/approvals/"+delAprID+"/decide", token, map[string]any{
		"decision": "allow",
	})
	if okCode != http.StatusOK {
		t.Fatalf("expected 200 on explicit allow, got %d", okCode)
	}
	delBody := <-delCh
	delRaw, _ := json.Marshal(delBody)
	if !strings.Contains(string(delRaw), `"ok":true`) {
		t.Fatalf("k8s_delete_resource failed: %s", delRaw)
	}

	// 3. Audit logs recorded both calls.
	_, auditRaw := doAuthJSON(t, http.MethodGet, ctrlTS.URL+"/api/audit?sessionId=sess-e2e-k8s", token, nil)
	if !strings.Contains(string(auditRaw), "k8s_apply_yaml_diff") || !strings.Contains(string(auditRaw), "k8s_delete_resource") {
		t.Fatalf("expected K8s MCP audit logs, got: %s", auditRaw)
	}
}

func TestE2EMCPLeaseIssueAndRevoke(t *testing.T) {
	state := &e2eK8sMockState{cmData: map[string]any{"mode": "dev"}, scale: 1}
	_, ctrlTS, gwTS, st, token, cid := setupK8sE2EServer(t, state)

	// Register root sessions before requesting MCP leases (R03).
	if err := st.RegisterSessionIdentity(context.Background(), "sess-sub-1", t.TempDir(), false); err != nil {
		t.Fatalf("RegisterSessionIdentity sess-sub-1: %v", err)
	}
	if err := st.RegisterSessionIdentity(context.Background(), "sess-sub-2", t.TempDir(), false); err != nil {
		t.Fatalf("RegisterSessionIdentity sess-sub-2: %v", err)
	}

	// Unauthenticated POST /api/mcp-leases must fail with 401.
	unauthCode, _ := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/mcp-leases", "", map[string]any{"sessionId": "sess-sub"})
	if unauthCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 on unauthenticated POST /api/mcp-leases, got %d", unauthCode)
	}

	// Issue ephemeral MCP-only lease token for Track 1 subscription session.
	code, raw := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/mcp-leases", token, map[string]any{"sessionId": "sess-sub-1"})
	if code != http.StatusOK {
		t.Fatalf("POST /api/mcp-leases failed: code=%d body=%s", code, raw)
	}
	var issued struct {
		Token     string `json:"token"`
		SessionID string `json:"sessionId"`
	}
	if err := json.Unmarshal(raw, &issued); err != nil {
		t.Fatalf("decode /api/mcp-leases response: %v", err)
	}
	if len(issued.Token) != 64 || issued.SessionID != "sess-sub-1" {
		t.Fatalf("unexpected /api/mcp-leases payload: %+v", issued)
	}
	if issued.Token == token {
		t.Fatal("MCP lease token must never equal master daemon token")
	}

	// GatewayHandler /mcp accepts the ephemeral MCP lease token.
	mcpCode, mcpBody := callMCPTool(t, gwTS.URL+"/mcp", issued.Token, "", "k8s_list_clusters", map[string]any{})
	mcpRaw, _ := json.Marshal(mcpBody)
	if mcpCode != http.StatusOK || !strings.Contains(string(mcpRaw), cid) {
		t.Fatalf("GatewayHandler /mcp with MCP lease failed (code=%d): %s", mcpCode, mcpRaw)
	}

	// Revoking via DELETE /api/leases/{token} invalidates it immediately.
	delCode, delRaw := doAuthJSON(t, http.MethodDelete, ctrlTS.URL+"/api/leases/"+issued.Token, token, nil)
	if delCode != http.StatusOK || !strings.Contains(string(delRaw), `"revoked":true`) {
		t.Fatalf("DELETE /api/leases/%s failed: code=%d body=%s", issued.Token, delCode, delRaw)
	}
	afterRevokeCode, _ := callMCPMethod(t, gwTS.URL+"/mcp", issued.Token, "", "tools/list", map[string]any{})
	if afterRevokeCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 after revoking MCP lease via /api/leases, got %d", afterRevokeCode)
	}

	// Issue a second MCP lease and revoke via DELETE /api/mcp-leases/{token}.
	code2, raw2 := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/mcp-leases", token, map[string]any{"sessionId": "sess-sub-2"})
	if code2 != http.StatusOK {
		t.Fatalf("second POST /api/mcp-leases failed: code=%d body=%s", code2, raw2)
	}
	var issued2 struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(raw2, &issued2)
	delCode2, delRaw2 := doAuthJSON(t, http.MethodDelete, ctrlTS.URL+"/api/mcp-leases/"+issued2.Token, token, nil)
	if delCode2 != http.StatusOK || !strings.Contains(string(delRaw2), `"revoked":true`) {
		t.Fatalf("DELETE /api/mcp-leases/%s failed: code=%d body=%s", issued2.Token, delCode2, delRaw2)
	}
	afterRevokeCode2, _ := callMCPMethod(t, gwTS.URL+"/mcp", issued2.Token, "", "tools/list", map[string]any{})
	if afterRevokeCode2 != http.StatusUnauthorized {
		t.Fatalf("expected 401 after revoking MCP lease via /api/mcp-leases, got %d", afterRevokeCode2)
	}
}

func TestE2EK8sImportKubeconfigYAML(t *testing.T) {
	state := &e2eK8sMockState{cmData: map[string]any{"k": "v1"}, scale: 1}
	_, ctrlTS, gwTS, _, token, _ := setupK8sE2EServer(t, state)

	// 1. GatewayHandler must strictly return 404 for POST /api/k8s/sources/import.
	gwCode, _ := doAuthJSON(t, http.MethodPost, gwTS.URL+"/api/k8s/sources/import", token, map[string]any{
		"name": "gw-test",
		"yaml": "apiVersion: v1\nkind: Config\n",
	})
	if gwCode != http.StatusNotFound {
		t.Fatalf("GatewayHandler POST /api/k8s/sources/import expected 404, got %d", gwCode)
	}

	// 2. Invalid YAML and empty fields must return HTTP 400 on ControlHandler.
	badPayloads := []map[string]any{
		{"name": "", "yaml": "apiVersion: v1\nkind: Config\n"},
		{"name": "empty-yaml", "yaml": ""},
		{"name": "bad-yaml", "yaml": "clusters: [broken"},
		{"name": "no-contexts", "yaml": "apiVersion: v1\nkind: Config\nclusters: []\ncontexts: []\n"},
	}
	for _, payload := range badPayloads {
		code, raw := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/k8s/sources/import", token, payload)
		if code != http.StatusBadRequest {
			t.Fatalf("expected 400 for payload %+v, got %d (%s)", payload, code, raw)
		}
	}

	// 3. Valid YAML import succeeds, persists source, and exposes cluster summary.
	importYAML := `apiVersion: v1
kind: Config
clusters:
- name: imported-c
  cluster:
    server: https://10.99.0.1:6443
users:
- name: imported-u
  user:
    token: tok
contexts:
- name: imported-ctx
  context:
    cluster: imported-c
    user: imported-u
current-context: imported-ctx
`
	okCode, okRaw := doAuthJSON(t, http.MethodPost, ctrlTS.URL+"/api/k8s/sources/import", token, map[string]any{
		"name": "staging-cluster",
		"yaml": importYAML,
	})
	if okCode != http.StatusOK {
		t.Fatalf("POST /api/k8s/sources/import expected 200, got %d: %s", okCode, okRaw)
	}
	var resp struct {
		Source   types.KubeconfigSource `json:"source"`
		Clusters []types.ClusterSummary `json:"clusters"`
	}
	if err := json.Unmarshal(okRaw, &resp); err != nil {
		t.Fatalf("decode import response: %v (%s)", err, okRaw)
	}
	if resp.Source.Kind != kubeconfig.SourceKindFile || resp.Source.ClusterCount != 1 {
		t.Fatalf("unexpected imported source: %+v", resp.Source)
	}
	found := false
	for _, c := range resp.Clusters {
		if c.ContextName == "imported-ctx" && c.SourceID == resp.Source.ID {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("expected imported-ctx in response clusters, got %+v", resp.Clusters)
	}
}

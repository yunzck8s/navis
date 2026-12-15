package cluster

import (
	"context"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	authv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/version"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/kubeconfig"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

func setupClusterEnv(t *testing.T, kubeYAML string, opts Options) (*store.Store, *kubeconfig.Manager, *Manager, *eventbus.Bus, string) {
	t.Helper()
	ctx := context.Background()
	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })

	bus := eventbus.New()
	homeDir := t.TempDir()
	kubeDir := filepath.Join(homeDir, ".kube")
	if err := os.MkdirAll(kubeDir, 0o755); err != nil {
		t.Fatal(err)
	}
	cfgPath := filepath.Join(kubeDir, "config")
	if err := os.WriteFile(cfgPath, []byte(kubeYAML), 0o600); err != nil {
		t.Fatal(err)
	}

	kc := kubeconfig.NewManager(st, bus, kubeconfig.Options{
		HomeDir:             homeDir,
		DisableEnvDiscovery: true,
	})
	if err := kc.Rescan(ctx); err != nil {
		t.Fatalf("kc.Rescan: %v", err)
	}

	mgr := NewManager(st, kc, bus, opts)
	if err := mgr.Start(ctx); err != nil {
		t.Fatalf("mgr.Start: %v", err)
	}
	t.Cleanup(func() { _ = mgr.Close() })

	return st, kc, mgr, bus, cfgPath
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func TestClusterStateMachineLazyConnectAndErrors(t *testing.T) {
	var authStatus atomic.Int32
	authStatus.Store(http.StatusOK)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/version" {
			code := int(authStatus.Load())
			if code != http.StatusOK {
				writeJSON(w, code, metav1.Status{
					TypeMeta: metav1.TypeMeta{APIVersion: "v1", Kind: "Status"},
					Status:   metav1.StatusFailure,
					Code:     int32(code),
					Reason:   metav1.StatusReasonUnauthorized,
					Message:  "token expired",
				})
				return
			}
			writeJSON(w, http.StatusOK, version.Info{GitVersion: "v1.31.2+k3s1"})
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	kubeYAML := fmt.Sprintf(`apiVersion: v1
kind: Config
clusters:
- name: test-c
  cluster:
    server: %s
users:
- name: test-u
  user:
    token: tok
contexts:
- name: test-ctx
  context:
    cluster: test-c
    user: test-u
current-context: test-ctx
`, srv.URL)

	_, _, mgr, _, cfgPath := setupClusterEnv(t, kubeYAML, Options{})
	cid := kubeconfig.ComputeClusterID(cfgPath, "test-ctx")

	// Initially lazy disconnected.
	sum, ok := mgr.GetClusterSummary(cid)
	if !ok || sum.Status != "disconnected" {
		t.Fatalf("expected initial disconnected status, got ok=%v status=%s", ok, sum.Status)
	}

	// Lazy connect via GetClusterConfig.
	ctx := context.Background()
	cfg, cs, dyn, err := mgr.GetClusterConfig(ctx, cid)
	if err != nil || cfg == nil || cs == nil || dyn == nil {
		t.Fatalf("GetClusterConfig failed: %v", err)
	}
	sum, _ = mgr.GetClusterSummary(cid)
	if sum.Status != "access_granted" || sum.K8sVersion != "v1.31.2+k3s1" || sum.Distribution != "k3s" {
		t.Fatalf("unexpected connected summary: %+v", sum)
	}

	// Disconnect transitions to disconnected.
	if err := mgr.Disconnect(ctx, cid); err != nil {
		t.Fatalf("Disconnect: %v", err)
	}
	sum, _ = mgr.GetClusterSummary(cid)
	if sum.Status != "disconnected" {
		t.Fatalf("expected disconnected, got %s", sum.Status)
	}

	// 401 -> access_denied.
	authStatus.Store(http.StatusUnauthorized)
	sum, err = mgr.Connect(ctx, cid)
	if err == nil || sum.Status != "access_denied" {
		t.Fatalf("expected access_denied on 401, got status=%s err=%v", sum.Status, err)
	}

	// Server closed -> offline.
	srv.Close()
	sum, err = mgr.Connect(ctx, cid)
	if err == nil || sum.Status != "offline" {
		t.Fatalf("expected offline when server closed, got status=%s err=%v", sum.Status, err)
	}
}

func TestHealthProbeBackoffAndReestablishAll(t *testing.T) {
	var failHealth atomic.Bool
	var probeHits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/version" {
			if failHealth.Load() {
				probeHits.Add(1)
				if hj, ok := w.(http.Hijacker); ok {
					conn, _, err := hj.Hijack()
					if err == nil {
						_ = conn.Close()
						return
					}
				}
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			writeJSON(w, http.StatusOK, version.Info{GitVersion: "v1.30.0"})
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	kubeYAML := fmt.Sprintf(`apiVersion: v1
kind: Config
clusters:
- name: c
  cluster:
    server: %s
users:
- name: u
  user:
    token: tok
contexts:
- name: probe-ctx
  context:
    cluster: c
    user: u
`, srv.URL)

	_, _, mgr, _, cfgPath := setupClusterEnv(t, kubeYAML, Options{
		HealthProbeInterval: 40 * time.Millisecond,
		BackoffBase:         40 * time.Millisecond,
		BackoffMax:          120 * time.Millisecond,
		CoalesceWindow:      50 * time.Millisecond,
	})
	cid := kubeconfig.ComputeClusterID(cfgPath, "probe-ctx")

	ctx := context.Background()
	if _, err := mgr.Connect(ctx, cid); err != nil {
		t.Fatalf("Connect: %v", err)
	}

	// Trigger probe failure -> offline.
	failHealth.Store(true)
	waitForStatus(t, mgr, cid, "offline", 2*time.Second)

	// Recover server -> backoff reconnect restores access_granted.
	failHealth.Store(false)
	waitForStatus(t, mgr, cid, "access_granted", 2*time.Second)

	// Test ReestablishAll coalesce window.
	failHealth.Store(true)
	waitForStatus(t, mgr, cid, "offline", 2*time.Second)
	failHealth.Store(false)
	for i := 0; i < 5; i++ {
		mgr.ReestablishAll()
	}
	waitForStatus(t, mgr, cid, "access_granted", 2*time.Second)
}

func waitForStatus(t *testing.T, mgr *Manager, cid string, want string, timeout time.Duration) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if sum, ok := mgr.GetClusterSummary(cid); ok && string(sum.Status) == want {
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	sum, _ := mgr.GetClusterSummary(cid)
	t.Fatalf("timed out waiting for cluster %s status %q (last=%q msg=%q)", cid, want, sum.Status, sum.StatusMessage)
}

func TestWeightedSemaphoreMaxConcurrent(t *testing.T) {
	var currentInFlight atomic.Int32
	var maxInFlight atomic.Int32

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/version" {
			writeJSON(w, http.StatusOK, version.Info{GitVersion: "v1.31.0"})
			return
		}
		cur := currentInFlight.Add(1)
		for {
			prev := maxInFlight.Load()
			if cur <= prev || maxInFlight.CompareAndSwap(prev, cur) {
				break
			}
		}
		time.Sleep(40 * time.Millisecond)
		currentInFlight.Add(-1)
		writeJSON(w, http.StatusOK, corev1.NamespaceList{
			TypeMeta: metav1.TypeMeta{APIVersion: "v1", Kind: "NamespaceList"},
		})
	}))
	defer srv.Close()

	kubeYAML := fmt.Sprintf(`apiVersion: v1
kind: Config
clusters:
- name: c
  cluster:
    server: %s
users:
- name: u
  user:
    token: tok
contexts:
- name: sem-ctx
  context:
    cluster: c
    user: u
`, srv.URL)

	_, _, mgr, _, cfgPath := setupClusterEnv(t, kubeYAML, Options{MaxConcurrentREST: 5})
	cid := kubeconfig.ComputeClusterID(cfgPath, "sem-ctx")

	ctx := context.Background()
	_, cs, _, err := mgr.GetClusterConfig(ctx, cid)
	if err != nil {
		t.Fatalf("GetClusterConfig: %v", err)
	}

	var wg sync.WaitGroup
	for i := 0; i < 15; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, _ = cs.CoreV1().Namespaces().List(ctx, metav1.ListOptions{})
		}()
	}
	wg.Wait()

	if max := maxInFlight.Load(); max > 5 || max == 0 {
		t.Fatalf("expected 1 <= maxInFlight <= 5, got %d", max)
	}
}

func TestTransportTLSAndHTTPProxy(t *testing.T) {
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/version" {
			writeJSON(w, http.StatusOK, version.Info{GitVersion: "v1.31.0"})
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	certPEM := pem.EncodeToMemory(&pem.Block{
		Type:  "CERTIFICATE",
		Bytes: srv.Certificate().Raw,
	})

	kubeYAML := fmt.Sprintf(`apiVersion: v1
kind: Config
clusters:
- name: tls-c
  cluster:
    server: %s
users:
- name: u
  user:
    token: tok
contexts:
- name: tls-ctx
  context:
    cluster: tls-c
    user: u
`, srv.URL)

	// 1. Without custom CA or InsecureSkipVerify -> fails TLS -> offline.
	_, _, mgrNoCA, _, cfgPath1 := setupClusterEnv(t, kubeYAML, Options{})
	cid1 := kubeconfig.ComputeClusterID(cfgPath1, "tls-ctx")
	sum, err := mgrNoCA.Connect(context.Background(), cid1)
	if err == nil || sum.Status != "offline" {
		t.Fatalf("expected TLS untrusted cert -> offline, got status=%s err=%v", sum.Status, err)
	}

	// 2. UpdateClusterPrefs InsecureSkipVerify = true -> access_granted.
	insecure := true
	sum, err = mgrNoCA.UpdateClusterPrefs(context.Background(), cid1, store.K8sClusterPrefsUpdate{
		InsecureSkipVerify: &insecure,
	})
	if err != nil {
		t.Fatalf("UpdateClusterPrefs: %v", err)
	}
	sum, err = mgrNoCA.Connect(context.Background(), cid1)
	if err != nil || sum.Status != "access_granted" {
		t.Fatalf("expected InsecureSkipVerify to succeed, got status=%s err=%v", sum.Status, err)
	}

	// 3. Custom CA PEM -> access_granted without InsecureSkipVerify.
	_, _, mgrWithCA, _, cfgPath2 := setupClusterEnv(t, kubeYAML, Options{
		CustomCAData: certPEM,
	})
	cid2 := kubeconfig.ComputeClusterID(cfgPath2, "tls-ctx")
	sum, err = mgrWithCA.Connect(context.Background(), cid2)
	if err != nil || sum.Status != "access_granted" {
		t.Fatalf("expected CustomCAData to succeed, got status=%s err=%v", sum.Status, err)
	}

	// 3b. ExtraRootCAsPEM -> access_granted without InsecureSkipVerify.
	_, _, mgrWithExtraCA, _, cfgPathExtra := setupClusterEnv(t, kubeYAML, Options{
		ExtraRootCAsPEM: certPEM,
	})
	cidExtra := kubeconfig.ComputeClusterID(cfgPathExtra, "tls-ctx")
	sum, err = mgrWithExtraCA.Connect(context.Background(), cidExtra)
	if err != nil || sum.Status != "access_granted" {
		t.Fatalf("expected ExtraRootCAsPEM to succeed, got status=%s err=%v", sum.Status, err)
	}

	// 4. HTTP Proxy URL routing check.
	var proxied atomic.Bool
	plainTarget := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, version.Info{GitVersion: "v1.31.1"})
	}))
	defer plainTarget.Close()

	proxySrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		proxied.Store(true)
		req, _ := http.NewRequestWithContext(r.Context(), r.Method, plainTarget.URL+r.URL.Path, nil)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadGateway)
			return
		}
		defer resp.Body.Close()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(resp.StatusCode)
		var body json.RawMessage
		_ = json.NewDecoder(resp.Body).Decode(&body)
		_ = json.NewEncoder(w).Encode(body)
	}))
	defer proxySrv.Close()

	proxyKubeYAML := fmt.Sprintf(`apiVersion: v1
kind: Config
clusters:
- name: p-c
  cluster:
    server: %s
users:
- name: u
  user:
    token: tok
contexts:
- name: proxy-ctx
  context:
    cluster: p-c
    user: u
`, plainTarget.URL)

	_, _, mgrProxy, _, cfgPath3 := setupClusterEnv(t, proxyKubeYAML, Options{})
	cid3 := kubeconfig.ComputeClusterID(cfgPath3, "proxy-ctx")
	pURL := proxySrv.URL
	if _, err := mgrProxy.UpdateClusterPrefs(context.Background(), cid3, store.K8sClusterPrefsUpdate{
		ProxyURL: &pURL,
	}); err != nil {
		t.Fatalf("UpdateClusterPrefs proxy: %v", err)
	}
	sum, err = mgrProxy.Connect(context.Background(), cid3)
	if err != nil || sum.Status != "access_granted" || !proxied.Load() {
		t.Fatalf("expected request via HTTP proxy, got status=%s proxied=%v err=%v", sum.Status, proxied.Load(), err)
	}
}

// TestExecHelperProcess acts as a deterministic cross-platform fake kubectl exec plugin.
func TestExecHelperProcess(t *testing.T) {
	mode := os.Getenv("NAVIS_EXEC_HELPER_MODE")
	if mode == "" {
		return
	}
	switch mode {
	case "ok":
		// Verify KUBECONFIG was stripped and KUBECACHEDIR was isolated.
		if os.Getenv("KUBECONFIG") != "" {
			fmt.Fprintln(os.Stderr, "KUBECONFIG was not stripped")
			os.Exit(2)
		}
		if os.Getenv("KUBECACHEDIR") == "" {
			fmt.Fprintln(os.Stderr, "KUBECACHEDIR was not set")
			os.Exit(3)
		}
		exp := time.Now().Add(10 * time.Minute).UTC().Format(time.RFC3339)
		fmt.Printf(`{"apiVersion":"client.authentication.k8s.io/v1","kind":"ExecCredential","status":{"token":"exec-tok-123","expirationTimestamp":%q}}`, exp)
		os.Exit(0)
	case "fail":
		fmt.Fprintln(os.Stderr, "SSO session expired; run aws sso login")
		os.Exit(1)
	case "sleep":
		time.Sleep(2 * time.Second)
		os.Exit(0)
	}
}

func TestExecCredentialPluginTimeoutAndDiagnostics(t *testing.T) {
	var gotToken atomic.Value
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if auth := r.Header.Get("Authorization"); auth != "" {
			gotToken.Store(auth)
		}
		writeJSON(w, http.StatusOK, version.Info{GitVersion: "v1.31.0"})
	}))
	defer srv.Close()

	certPEM := pem.EncodeToMemory(&pem.Block{
		Type:  "CERTIFICATE",
		Bytes: srv.Certificate().Raw,
	})

	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}

	makeYAML := func(mode string) string {
		return fmt.Sprintf(`apiVersion: v1
kind: Config
clusters:
- name: exec-c
  cluster:
    server: %s
users:
- name: exec-u
  user:
    exec:
      apiVersion: client.authentication.k8s.io/v1
      interactiveMode: IfAvailable
      command: %q
      args: ["-test.run=^TestExecHelperProcess$"]
      env:
      - name: NAVIS_EXEC_HELPER_MODE
        value: %s
contexts:
- name: exec-ctx
  context:
    cluster: exec-c
    user: exec-u
`, srv.URL, exe, mode)
	}

	// Ensure KUBECONFIG in parent env is stripped from exec child.
	t.Setenv("KUBECONFIG", "/should/be/stripped")
	cacheBase := t.TempDir()

	// 1. Success with isolated KUBECACHEDIR & KUBECONFIG stripped.
	_, _, mgrOK, _, cfg1 := setupClusterEnv(t, makeYAML("ok"), Options{
		ExecTimeout:  5 * time.Second,
		ExecCacheDir: cacheBase,
		CustomCAData: certPEM,
	})
	cid1 := kubeconfig.ComputeClusterID(cfg1, "exec-ctx")
	sum, err := mgrOK.Connect(context.Background(), cid1)
	if err != nil || sum.Status != "access_granted" {
		t.Fatalf("exec ok connect failed: status=%s msg=%s err=%v", sum.Status, sum.StatusMessage, err)
	}
	if got, _ := gotToken.Load().(string); got != "Bearer exec-tok-123" {
		t.Fatalf("expected Bearer exec-tok-123, got %q", got)
	}

	// 2. Failing plugin propagates stderr diagnostic & access_denied.
	_, _, mgrFail, _, cfg2 := setupClusterEnv(t, makeYAML("fail"), Options{
		ExecTimeout:  5 * time.Second,
		ExecCacheDir: cacheBase,
		CustomCAData: certPEM,
	})
	cid2 := kubeconfig.ComputeClusterID(cfg2, "exec-ctx")
	sum, err = mgrFail.Connect(context.Background(), cid2)
	if err == nil || sum.Status != "access_denied" || !strings.Contains(sum.StatusMessage, "SSO session expired") {
		t.Fatalf("expected access_denied with stderr diagnostic, got status=%s msg=%q err=%v", sum.Status, sum.StatusMessage, err)
	}

	// 3. Timed out plugin -> offline with timeout diagnostic.
	_, _, mgrSlow, _, cfg3 := setupClusterEnv(t, makeYAML("sleep"), Options{
		ExecTimeout:  80 * time.Millisecond,
		ExecCacheDir: cacheBase,
		CustomCAData: certPEM,
	})
	cid3 := kubeconfig.ComputeClusterID(cfg3, "exec-ctx")
	sum, err = mgrSlow.Connect(context.Background(), cid3)
	if err == nil || sum.Status != "offline" || !strings.Contains(sum.StatusMessage, "timed out") {
		t.Fatalf("expected offline timeout diagnostic, got status=%s msg=%q err=%v", sum.Status, sum.StatusMessage, err)
	}
}

func TestRBACWildcardShortCircuitSkipAndOverview(t *testing.T) {
	var ssarAllowed atomic.Bool
	ssarAllowed.Store(true)
	var ssrrCalls atomic.Int32

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/version":
			writeJSON(w, http.StatusOK, version.Info{GitVersion: "v1.31.4"})
		case "/api":
			writeJSON(w, http.StatusOK, metav1.APIVersions{Versions: []string{"v1"}})
		case "/api/v1":
			writeJSON(w, http.StatusOK, metav1.APIResourceList{
				GroupVersion: "v1",
				APIResources: []metav1.APIResource{
					{Name: "pods", Namespaced: true, Kind: "Pod", Verbs: metav1.Verbs{"get", "list", "watch", "delete"}},
					{Name: "pods/log", Namespaced: true, Kind: "Pod", Verbs: metav1.Verbs{"get"}},
					{Name: "pods/exec", Namespaced: true, Kind: "Pod", Verbs: metav1.Verbs{"create", "get"}},
					{Name: "pods/portforward", Namespaced: true, Kind: "Pod", Verbs: metav1.Verbs{"create", "get"}},
					{Name: "nodes", Namespaced: false, Kind: "Node", Verbs: metav1.Verbs{"get", "list"}},
				},
			})
		case "/apis":
			writeJSON(w, http.StatusOK, metav1.APIGroupList{
				Groups: []metav1.APIGroup{{
					Name:             "apps",
					Versions:         []metav1.GroupVersionForDiscovery{{GroupVersion: "apps/v1", Version: "v1"}},
					PreferredVersion: metav1.GroupVersionForDiscovery{GroupVersion: "apps/v1", Version: "v1"},
				}},
			})
		case "/apis/apps/v1":
			writeJSON(w, http.StatusOK, metav1.APIResourceList{
				GroupVersion: "apps/v1",
				APIResources: []metav1.APIResource{
					{Name: "deployments", Namespaced: true, Kind: "Deployment", Verbs: metav1.Verbs{"get", "list", "patch"}},
					{Name: "deployments/scale", Namespaced: true, Kind: "Scale", Verbs: metav1.Verbs{"get", "patch", "update"}},
				},
			})
		case "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews":
			var req authv1.SelfSubjectAccessReview
			_ = json.NewDecoder(r.Body).Decode(&req)
			req.Status.Allowed = ssarAllowed.Load()
			writeJSON(w, http.StatusCreated, req)
		case "/apis/authorization.k8s.io/v1/selfsubjectrulesreviews":
			ssrrCalls.Add(1)
			var req authv1.SelfSubjectRulesReview
			_ = json.NewDecoder(r.Body).Decode(&req)
			req.Status = authv1.SubjectRulesReviewStatus{
				ResourceRules: []authv1.ResourceRule{
					{
						APIGroups: []string{""},
						Resources: []string{"pods", "pods/log", "pods/exec"},
						Verbs:     []string{"get", "list", "create"},
					},
					{
						APIGroups: []string{"apps"},
						Resources: []string{"deployments/scale"},
						Verbs:     []string{"get", "update"},
					},
				},
			}
			writeJSON(w, http.StatusCreated, req)
		case "/api/v1/nodes":
			writeJSON(w, http.StatusOK, corev1.NodeList{
				TypeMeta: metav1.TypeMeta{APIVersion: "v1", Kind: "NodeList"},
				Items: []corev1.Node{
					{
						ObjectMeta: metav1.ObjectMeta{
							Name:   "n1",
							Labels: map[string]string{"node-role.kubernetes.io/control-plane": ""},
						},
						Status: corev1.NodeStatus{
							NodeInfo:   corev1.NodeSystemInfo{KubeletVersion: "v1.31.4"},
							Conditions: []corev1.NodeCondition{{Type: corev1.NodeReady, Status: corev1.ConditionTrue}},
							Capacity: corev1.ResourceList{
								corev1.ResourceCPU:    resource.MustParse("4"),
								corev1.ResourceMemory: resource.MustParse("8Gi"),
							},
							Allocatable: corev1.ResourceList{
								corev1.ResourceCPU:    resource.MustParse("3800m"),
								corev1.ResourceMemory: resource.MustParse("7Gi"),
							},
						},
					},
					{
						ObjectMeta: metav1.ObjectMeta{Name: "n2"},
						Status: corev1.NodeStatus{
							NodeInfo:   corev1.NodeSystemInfo{KubeletVersion: "v1.30.9"},
							Conditions: []corev1.NodeCondition{{Type: corev1.NodeReady, Status: corev1.ConditionFalse}},
							Capacity: corev1.ResourceList{
								corev1.ResourceCPU:    resource.MustParse("4"),
								corev1.ResourceMemory: resource.MustParse("8Gi"),
							},
							Allocatable: corev1.ResourceList{
								corev1.ResourceCPU:    resource.MustParse("4"),
								corev1.ResourceMemory: resource.MustParse("8Gi"),
							},
						},
					},
				},
			})
		case "/api/v1/namespaces":
			writeJSON(w, http.StatusOK, corev1.NamespaceList{
				TypeMeta: metav1.TypeMeta{APIVersion: "v1", Kind: "NamespaceList"},
				Items: []corev1.Namespace{
					{ObjectMeta: metav1.ObjectMeta{Name: "default"}},
					{ObjectMeta: metav1.ObjectMeta{Name: "kube-system"}},
				},
			})
		case "/api/v1/pods":
			writeJSON(w, http.StatusOK, corev1.PodList{
				TypeMeta: metav1.TypeMeta{APIVersion: "v1", Kind: "PodList"},
				Items: []corev1.Pod{
					{
						ObjectMeta: metav1.ObjectMeta{Name: "p1", Namespace: "default"},
						Spec: corev1.PodSpec{
							Containers: []corev1.Container{{
								Name: "c1",
								Resources: corev1.ResourceRequirements{
									Requests: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("500m")},
									Limits:   corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("1")},
								},
							}},
						},
						Status: corev1.PodStatus{Phase: corev1.PodRunning},
					},
					{
						ObjectMeta: metav1.ObjectMeta{Name: "p2", Namespace: "default"},
						Status:     corev1.PodStatus{Phase: corev1.PodPending},
					},
				},
			})
		case "/api/v1/events":
			writeJSON(w, http.StatusOK, corev1.EventList{
				TypeMeta: metav1.TypeMeta{APIVersion: "v1", Kind: "EventList"},
				Items: []corev1.Event{
					{
						ObjectMeta:     metav1.ObjectMeta{Name: "ev1", Namespace: "default", UID: "u-ev-1"},
						Type:           corev1.EventTypeWarning,
						Reason:         "FailedScheduling",
						Message:        "0/2 nodes available",
						InvolvedObject: corev1.ObjectReference{Kind: "Pod", Name: "p2"},
						LastTimestamp:  metav1.NewTime(time.Now()),
					},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	kubeYAML := fmt.Sprintf(`apiVersion: v1
kind: Config
clusters:
- name: rbac-c
  cluster:
    server: %s
users:
- name: u
  user:
    token: tok
contexts:
- name: rbac-ctx
  context:
    cluster: rbac-c
    user: u
`, srv.URL)

	_, _, mgr, _, cfgPath := setupClusterEnv(t, kubeYAML, Options{})
	cid := kubeconfig.ComputeClusterID(cfgPath, "rbac-ctx")
	ctx := context.Background()

	// 1. Wildcard short-circuit: SSRR must NOT be called.
	caps, err := mgr.GetCapabilities(ctx, cid)
	if err != nil {
		t.Fatalf("GetCapabilities wildcard: %v", err)
	}
	if ssrrCalls.Load() != 0 {
		t.Fatalf("expected wildcard short-circuit to skip SSRR, got %d calls", ssrrCalls.Load())
	}
	if len(caps.AllowedActions["v1/pods"]) != 4 {
		t.Fatalf("expected all 4 verbs on v1/pods, got %v", caps.AllowedActions["v1/pods"])
	}

	// 2. Non-wildcard -> calls SSRR and restricts v1/pods to [get, list].
	ssarAllowed.Store(false)
	mgr.InvalidateCapabilities(cid)
	caps, err = mgr.GetCapabilities(ctx, cid)
	if err != nil {
		t.Fatalf("GetCapabilities rules review: %v", err)
	}
	if ssrrCalls.Load() == 0 {
		t.Fatalf("expected SSRR to be called when wildcard is false")
	}
	if got := caps.AllowedActions["v1/pods"]; len(got) != 2 || got[0] != "get" || got[1] != "list" {
		t.Fatalf("expected [get list] on v1/pods, got %v", got)
	}
	if got := caps.AllowedActions["v1/pods/log"]; len(got) != 1 || got[0] != "get" {
		t.Fatalf("expected [get] on v1/pods/log, got %v", got)
	}
	if got := caps.AllowedActions["v1/pods/exec"]; len(got) != 2 || got[0] != "create" || got[1] != "get" {
		t.Fatalf("expected [create get] on v1/pods/exec, got %v", got)
	}
	if got := caps.AllowedActions["v1/pods/portforward"]; len(got) != 0 {
		t.Fatalf("expected [] on v1/pods/portforward, got %v", got)
	}
	if got := caps.AllowedActions["apps/v1/deployments/scale"]; len(got) != 2 || got[0] != "get" || got[1] != "update" {
		t.Fatalf("expected [get update] on apps/v1/deployments/scale, got %v", got)
	}
	if got := caps.AllowedActions["v1/nodes"]; len(got) != 0 {
		t.Fatalf("expected no verbs on v1/nodes, got %v", got)
	}

	// 3. SkipRulesReview skips both SSAR and SSRR.
	prevSSRR := ssrrCalls.Load()
	skip := true
	if _, err := mgr.UpdateClusterPrefs(ctx, cid, store.K8sClusterPrefsUpdate{
		SkipRulesReview: &skip,
	}); err != nil {
		t.Fatalf("UpdateClusterPrefs: %v", err)
	}
	caps, err = mgr.GetCapabilities(ctx, cid)
	if err != nil || !caps.RulesReviewSkipped {
		t.Fatalf("expected RulesReviewSkipped=true, err=%v", err)
	}
	if ssrrCalls.Load() != prevSSRR {
		t.Fatalf("expected no additional SSRR calls when SkipRulesReview=true")
	}

	// 4. ListNamespaces & GetClusterOverview.
	ns, err := mgr.ListNamespaces(ctx, cid)
	if err != nil || len(ns) != 2 {
		t.Fatalf("ListNamespaces: len=%d err=%v", len(ns), err)
	}

	ov, err := mgr.GetClusterOverview(ctx, cid)
	if err != nil {
		t.Fatalf("GetClusterOverview: %v", err)
	}
	if ov.NodesReady != 1 || ov.NodesTotal != 2 {
		t.Fatalf("expected 1/2 ready nodes, got %d/%d", ov.NodesReady, ov.NodesTotal)
	}
	if !ov.VersionSkewDetected || len(ov.KubeletVersions) != 2 {
		t.Fatalf("expected kubelet skew detected, got versions=%v skew=%v", ov.KubeletVersions, ov.VersionSkewDetected)
	}
	if ov.PodCount != 2 || ov.PodsRunning != 1 || ov.PodsPending != 1 {
		t.Fatalf("unexpected pod counts: %+v", ov)
	}
	if ov.CPUCapacityCores == nil || *ov.CPUCapacityCores != 8 || ov.CPURequestsCores == nil || *ov.CPURequestsCores != 0.5 {
		t.Fatalf("unexpected CPU capacity/requests: cap=%v req=%v", ov.CPUCapacityCores, ov.CPURequestsCores)
	}
	if len(ov.RecentWarnings) != 1 || ov.RecentWarnings[0].Name != "ev1" {
		t.Fatalf("expected 1 recent warning ev1, got %+v", ov.RecentWarnings)
	}
	wSum := ov.RecentWarnings[0].Summary
	for _, k := range []string{"type", "reason", "message", "count", "involvedObject", "involvedKind", "involvedName", "objectName", "source", "lastTimestamp", "lastSeen"} {
		if _, ok := wSum[k]; !ok {
			t.Fatalf("warning summary missing key %q: %+v", k, wSum)
		}
	}
	if wSum["involvedKind"] != "Pod" || wSum["involvedName"] != "p2" || wSum["objectName"] != "p2" {
		t.Fatalf("unexpected warning involved fields: %+v", wSum)
	}
}

func TestDeletedClusterSyncEmitsClustersReloaded(t *testing.T) {
	kubeYAML := `apiVersion: v1
kind: Config
clusters:
- name: c1
  cluster:
    server: https://10.0.0.1:6443
- name: c2
  cluster:
    server: https://10.0.0.2:6443
users:
- name: u
  user:
    token: tok
contexts:
- name: ctx-1
  context:
    cluster: c1
    user: u
- name: ctx-2
  context:
    cluster: c2
    user: u
`
	_, kc, mgr, bus, cfgPath := setupClusterEnv(t, kubeYAML, Options{})
	evCh, unsub := bus.Subscribe(32)
	defer unsub()

	// Remove ctx-2 from kubeconfig and rescan
	oneCtx := `apiVersion: v1
kind: Config
clusters:
- name: c1
  cluster:
    server: https://10.0.0.1:6443
users:
- name: u
  user:
    token: tok
contexts:
- name: ctx-1
  context:
    cluster: c1
    user: u
`
	if err := os.WriteFile(cfgPath, []byte(oneCtx), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := kc.Rescan(context.Background()); err != nil {
		t.Fatalf("kc.Rescan: %v", err)
	}

	cid2 := kubeconfig.ComputeClusterID(cfgPath, "ctx-2")
	if _, ok := mgr.GetClusterSummary(cid2); ok {
		t.Fatalf("expected deleted cluster %s pruned from manager", cid2)
	}

	var sawMgrReload bool
	deadline := time.After(2 * time.Second)
	for !sawMgrReload {
		select {
		case ev := <-evCh:
			if ev.Type == kubeconfig.EventClusterState {
				if m, ok := ev.Payload.(map[string]any); ok && m["type"] == "clusters.reloaded" {
					sawMgrReload = true
				}
			}
		case <-deadline:
			t.Fatalf("timed out waiting for clusters.reloaded event after pruning deleted cluster")
		}
	}
}

package metrics

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

type fakeClusterProvider struct {
	mu        sync.Mutex
	restCfg   *rest.Config
	clientset kubernetes.Interface
	prefs     store.K8sCluster
}

func (f *fakeClusterProvider) GetClusterConfig(_ context.Context, _ string) (*rest.Config, kubernetes.Interface, dynamic.Interface, error) {
	return f.restCfg, f.clientset, nil, nil
}

func (f *fakeClusterProvider) GetClusterSummary(clusterID string) (types.ClusterSummary, bool) {
	return types.ClusterSummary{ID: clusterID, Name: "test", Status: types.ClusterStatusAccessGranted}, true
}

func (f *fakeClusterProvider) ListClusterSummaries() []types.ClusterSummary { return nil }
func (f *fakeClusterProvider) MarkClusterUsed(_ string) func()             { return func() {} }
func (f *fakeClusterProvider) GetClusterPrefs(_ string) (store.K8sCluster, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.prefs, f.prefs.ID != ""
}

func TestPrometheusPriority1DiscoveryProxyConcurrencyAndBackoff(t *testing.T) {
	var proxyHits atomic.Int32
	var activeProxy atomic.Int32
	var maxConcurrent atomic.Int32

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/namespaces/monitoring/services/prometheus-k8s":
			_ = json.NewEncoder(w).Encode(corev1.Service{
				TypeMeta:   metav1.TypeMeta{APIVersion: "v1", Kind: "Service"},
				ObjectMeta: metav1.ObjectMeta{Name: "prometheus-k8s", Namespace: "monitoring"},
				Spec: corev1.ServiceSpec{
					Ports: []corev1.ServicePort{{Name: "web", Port: 9090}},
				},
			})
		case "/api/v1/namespaces/monitoring/services/http:prometheus-k8s:web/proxy/api/v1/query_range":
			cur := activeProxy.Add(1)
			for {
				prev := maxConcurrent.Load()
				if cur <= prev || maxConcurrent.CompareAndSwap(prev, cur) {
					break
				}
			}
			time.Sleep(15 * time.Millisecond)
			activeProxy.Add(-1)

			hit := proxyHits.Add(1)
			if hit == 1 {
				// First attempt fails -> backoff retry succeeds on attempt 2.
				http.Error(w, "upstream timeout", http.StatusBadGateway)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"status": "success",
				"data": map[string]any{
					"resultType": "matrix",
					"result": []any{
						map[string]any{
							"metric": map[string]string{},
							"values": [][]any{
								{float64(1700000000), "1.25"},
								{float64(1700000030), "1.50"},
							},
						},
					},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cfg := &rest.Config{
		Host:          srv.URL,
		ContentConfig: rest.ContentConfig{ContentType: "application/json"},
	}
	cs, _ := kubernetes.NewForConfig(cfg)
	prov := NewProvider(&fakeClusterProvider{restCfg: cfg, clientset: cs})
	prov.prom.retryDelay = 10 * time.Millisecond

	// Run two concurrent queries to verify concurrency=1 limit on Prometheus proxy.
	var wg sync.WaitGroup
	errs := make(chan error, 2)
	results := make(chan MetricsResult, 2)

	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res, err := prov.Query(context.Background(), types.MetricsQuery{
				ClusterID: "cl-prom",
				Scope:     "cluster",
				Metric:    "cpu",
			})
			if err != nil {
				errs <- err
				return
			}
			results <- res
		}()
	}
	wg.Wait()
	close(errs)
	close(results)

	for err := range errs {
		t.Fatalf("unexpected query error: %v", err)
	}
	if maxConcurrent.Load() > 1 {
		t.Fatalf("expected prometheus proxy concurrency <= 1, got %d", maxConcurrent.Load())
	}
	for res := range results {
		if res.Source != "prometheus" || len(res.Series) != 1 || len(res.Series[0].Points) != 2 {
			t.Fatalf("unexpected prometheus result: %+v", res)
		}
		if res.Series[0].Points[1].Value != 1.5 {
			t.Fatalf("expected 1.5, got %v", res.Series[0].Points[1].Value)
		}
	}
}

func TestMetricsServerCacheTTLRollingHistoryAndFallback(t *testing.T) {
	var apiHits atomic.Int32
	var cpuMillis atomic.Int32
	cpuMillis.Store(250)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/apis/metrics.k8s.io/v1beta1/nodes":
			apiHits.Add(1)
			m := cpuMillis.Load()
			_ = json.NewEncoder(w).Encode(map[string]any{
				"kind":       "NodeMetricsList",
				"apiVersion": "metrics.k8s.io/v1beta1",
				"items": []any{
					map[string]any{
						"metadata": map[string]any{"name": "node-1"},
						"usage":    map[string]any{"cpu": fmt.Sprintf("%dm", m), "memory": "1Gi"},
					},
				},
			})
		case "/apis/metrics.k8s.io/v1beta1/pods":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"kind":       "PodMetricsList",
				"apiVersion": "metrics.k8s.io/v1beta1",
				"items": []any{
					map[string]any{
						"metadata": map[string]any{"name": "web-1", "namespace": "default"},
						"containers": []any{
							map[string]any{
								"name":  "nginx",
								"usage": map[string]any{"cpu": "500000000n", "memory": "128Mi"},
							},
						},
					},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cfg := &rest.Config{
		Host:          srv.URL,
		ContentConfig: rest.ContentConfig{ContentType: "application/json"},
	}
	cs, _ := kubernetes.NewForConfig(cfg)
	fc := &fakeClusterProvider{
		restCfg:   cfg,
		clientset: cs,
		prefs:     store.K8sCluster{ID: "cl-ms", MetricsOverride: "metrics-server"},
	}
	prov := NewProvider(fc)

	now := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	var nowMu sync.Mutex
	prov.nowFn = func() time.Time {
		nowMu.Lock()
		defer nowMu.Unlock()
		return now
	}

	// 1. First query populates cache + 1st history sample
	res1, err := prov.Query(context.Background(), types.MetricsQuery{
		ClusterID: "cl-ms",
		Scope:     "node",
		TargetName: "node-1",
		Metric:    "both",
	})
	if err != nil {
		t.Fatalf("Query 1: %v", err)
	}
	if res1.Source != "metrics-server" || len(res1.Series) != 2 {
		t.Fatalf("unexpected res1: %+v", res1)
	}
	if res1.Series[0].Points[0].Value != 0.25 {
		t.Fatalf("expected 0.25 cores, got %v", res1.Series[0].Points[0].Value)
	}
	if res1.Series[1].Points[0].Value != float64(1024*1024*1024) {
		t.Fatalf("expected 1Gi bytes, got %v", res1.Series[1].Points[0].Value)
	}
	if apiHits.Load() != 1 {
		t.Fatalf("expected 1 API hit, got %d", apiHits.Load())
	}

	// 2. Query within 50s cache TTL uses cache (no extra API hit)
	nowMu.Lock()
	now = now.Add(30 * time.Second)
	nowMu.Unlock()
	_, err = prov.Query(context.Background(), types.MetricsQuery{
		ClusterID:  "cl-ms",
		Scope:      "pod",
		Namespace:  "default",
		TargetName: "web-1",
		Container:  "nginx",
		Metric:     "cpu",
	})
	if err != nil {
		t.Fatalf("Query 2 (cached pod): %v", err)
	}
	if apiHits.Load() != 1 {
		t.Fatalf("expected cached hit without new API call, got hits=%d", apiHits.Load())
	}

	// 3. Advance past 50s TTL 130 times -> verify 120-sample ring cap
	for i := 0; i < 130; i++ {
		nowMu.Lock()
		now = now.Add(55 * time.Second)
		nowMu.Unlock()
		cpuMillis.Store(int32(300 + i))
		_, err := prov.Query(context.Background(), types.MetricsQuery{
			ClusterID:    "cl-ms",
			Scope:        "cluster",
			Metric:       "cpu",
			RangeSeconds: 7 * 86400,
		})
		if err != nil {
			t.Fatalf("Query loop %d: %v", i, err)
		}
	}

	finalRes, err := prov.Query(context.Background(), types.MetricsQuery{
		ClusterID:    "cl-ms",
		Scope:        "cluster",
		Metric:       "cpu",
		RangeSeconds: 7 * 86400,
	})
	if err != nil {
		t.Fatalf("final Query: %v", err)
	}
	pts := finalRes.Series[0].Points
	if len(pts) != 120 {
		t.Fatalf("expected 120 rolling samples, got %d", len(pts))
	}
	// Latest value should correspond to i=129 -> 429m = 0.429 cores.
	if pts[len(pts)-1].Value != 0.429 {
		t.Fatalf("expected latest sample 0.429, got %v", pts[len(pts)-1].Value)
	}

	// 4. GetClusterUsageSummary
	cpuPtr, memPtr, src := prov.GetClusterUsageSummary(context.Background(), "cl-ms")
	if src != "metrics-server" || cpuPtr == nil || memPtr == nil || *cpuPtr != 0.429 {
		t.Fatalf("unexpected GetClusterUsageSummary: cpu=%v mem=%v src=%s", cpuPtr, memPtr, src)
	}

	// 5. Fallback to "none" when neither Prometheus nor metrics-server is present
	emptySrv := httptest.NewServer(http.NotFoundHandler())
	defer emptySrv.Close()
	emptyCfg := &rest.Config{Host: emptySrv.URL}
	emptyCS, _ := kubernetes.NewForConfig(emptyCfg)
	noneProv := NewProvider(&fakeClusterProvider{restCfg: emptyCfg, clientset: emptyCS})
	noneRes, err := noneProv.Query(context.Background(), types.MetricsQuery{
		ClusterID: "cl-none",
		Scope:     "cluster",
		Metric:    "both",
	})
	if err != nil {
		t.Fatalf("expected nil error on unavailable metrics, got %v", err)
	}
	if noneRes.Source != "none" || len(noneRes.Series) != 0 {
		t.Fatalf("expected source=none with empty series, got %+v", noneRes)
	}
}

func TestGetSnapshotNodesPodsNamespaceFilterAndCacheReuse(t *testing.T) {
	var apiHits atomic.Int32

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/apis/metrics.k8s.io/v1beta1/nodes":
			apiHits.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"kind":       "NodeMetricsList",
				"apiVersion": "metrics.k8s.io/v1beta1",
				"items": []any{
					map[string]any{
						"metadata": map[string]any{"name": "node-a"},
						"usage":    map[string]any{"cpu": "500m", "memory": "2Gi"},
					},
					map[string]any{
						"metadata": map[string]any{"name": "node-b"},
						"usage":    map[string]any{"cpu": "1500m", "memory": "4Gi"},
					},
				},
			})
		case "/apis/metrics.k8s.io/v1beta1/pods":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"kind":       "PodMetricsList",
				"apiVersion": "metrics.k8s.io/v1beta1",
				"items": []any{
					map[string]any{
						"metadata": map[string]any{"name": "web-1", "namespace": "default"},
						"containers": []any{
							map[string]any{"name": "app", "usage": map[string]any{"cpu": "100m", "memory": "64Mi"}},
							map[string]any{"name": "sidecar", "usage": map[string]any{"cpu": "50m", "memory": "32Mi"}},
						},
					},
					map[string]any{
						"metadata": map[string]any{"name": "coredns-1", "namespace": "kube-system"},
						"containers": []any{
							map[string]any{"name": "coredns", "usage": map[string]any{"cpu": "200m", "memory": "128Mi"}},
						},
					},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cfg := &rest.Config{
		Host:          srv.URL,
		ContentConfig: rest.ContentConfig{ContentType: "application/json"},
	}
	cs, _ := kubernetes.NewForConfig(cfg)
	prov := NewProvider(&fakeClusterProvider{restCfg: cfg, clientset: cs})
	now := time.Date(2026, 12, 15, 11, 0, 0, 0, time.UTC)
	prov.nowFn = func() time.Time { return now }

	// 1. Nodes snapshot populates cache (1 API hit)
	nodesSnap, err := prov.GetSnapshot(context.Background(), "cl-snap", "nodes", "")
	if err != nil {
		t.Fatalf("GetSnapshot nodes: %v", err)
	}
	if nodesSnap.Source != "metrics-server" || len(nodesSnap.Items) != 2 {
		t.Fatalf("unexpected nodesSnap: %+v", nodesSnap)
	}
	if nodesSnap.Items["node-a"].CpuCores != 0.5 || nodesSnap.Items["node-a"].MemoryBytes != float64(2*1024*1024*1024) {
		t.Fatalf("unexpected node-a metrics: %+v", nodesSnap.Items["node-a"])
	}
	if apiHits.Load() != 1 {
		t.Fatalf("expected 1 API hit, got %d", apiHits.Load())
	}

	// 2. Pods snapshot all namespaces within 50s TTL -> zero extra API hits
	now = now.Add(20 * time.Second)
	allPodsSnap, err := prov.GetSnapshot(context.Background(), "cl-snap", "pods", "")
	if err != nil {
		t.Fatalf("GetSnapshot all pods: %v", err)
	}
	if len(allPodsSnap.Items) != 2 {
		t.Fatalf("expected 2 pods across namespaces, got %d", len(allPodsSnap.Items))
	}
	if apiHits.Load() != 1 {
		t.Fatalf("expected cached hit without extra API call, got %d", apiHits.Load())
	}

	// 3. Pods snapshot filtered to namespace="default"
	nsPodsSnap, err := prov.GetSnapshot(context.Background(), "cl-snap", "pods", "default")
	if err != nil {
		t.Fatalf("GetSnapshot default pods: %v", err)
	}
	if len(nsPodsSnap.Items) != 1 {
		t.Fatalf("expected 1 pod in default namespace, got %+v", nsPodsSnap.Items)
	}
	webItem, ok := nsPodsSnap.Items["default/web-1"]
	if !ok || math.Abs(webItem.CpuCores-0.15) > 1e-9 || webItem.MemoryBytes != float64(96*1024*1024) {
		t.Fatalf("unexpected default/web-1 metrics: ok=%v item=%+v", ok, webItem)
	}

	// 4. Invalid scope returns error
	if _, err := prov.GetSnapshot(context.Background(), "cl-snap", "containers", ""); err == nil {
		t.Fatal("expected error for invalid snapshot scope")
	}

	// 5. Unavailable metrics-server returns source=none and empty non-nil Items
	emptySrv := httptest.NewServer(http.NotFoundHandler())
	defer emptySrv.Close()
	emptyCfg := &rest.Config{Host: emptySrv.URL}
	emptyCS, _ := kubernetes.NewForConfig(emptyCfg)
	noneProv := NewProvider(&fakeClusterProvider{restCfg: emptyCfg, clientset: emptyCS})
	noneSnap, err := noneProv.GetSnapshot(context.Background(), "cl-none", "nodes", "")
	if err != nil {
		t.Fatalf("expected nil error when unavailable, got %v", err)
	}
	if noneSnap.Source != "none" || noneSnap.Items == nil || len(noneSnap.Items) != 0 {
		t.Fatalf("unexpected unavailable snapshot: %+v", noneSnap)
	}
}

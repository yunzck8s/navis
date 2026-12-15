package watch

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

type fakeClusterProvider struct {
	mu       sync.Mutex
	configs  map[string]*rest.Config
	usedCnt  map[string]int
	prefs    map[string]store.K8sCluster
}

func newFakeClusterProvider(clusterID, serverURL string) *fakeClusterProvider {
	return &fakeClusterProvider{
		configs: map[string]*rest.Config{
			clusterID: {Host: serverURL},
		},
		usedCnt: make(map[string]int),
		prefs: map[string]store.K8sCluster{
			clusterID: {ID: clusterID, Name: clusterID, ServerURL: serverURL},
		},
	}
}

func (f *fakeClusterProvider) GetClusterConfig(_ context.Context, clusterID string) (*rest.Config, kubernetes.Interface, dynamic.Interface, error) {
	f.mu.Lock()
	cfg, ok := f.configs[clusterID]
	f.mu.Unlock()
	if !ok {
		return nil, nil, nil, fmt.Errorf("cluster %q not found", clusterID)
	}
	cs, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		return nil, nil, nil, err
	}
	dyn, err := dynamic.NewForConfig(cfg)
	if err != nil {
		return nil, nil, nil, err
	}
	return rest.CopyConfig(cfg), cs, dyn, nil
}

func (f *fakeClusterProvider) GetClusterSummary(clusterID string) (types.ClusterSummary, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	p, ok := f.prefs[clusterID]
	if !ok {
		return types.ClusterSummary{}, false
	}
	return types.ClusterSummary{ID: p.ID, Name: p.Name, ServerURL: p.ServerURL, Status: types.ClusterStatusAccessGranted}, true
}

func (f *fakeClusterProvider) ListClusterSummaries() []types.ClusterSummary {
	return nil
}

func (f *fakeClusterProvider) MarkClusterUsed(clusterID string) func() {
	f.mu.Lock()
	f.usedCnt[clusterID]++
	f.mu.Unlock()
	var once sync.Once
	return func() {
		once.Do(func() {
			f.mu.Lock()
			f.usedCnt[clusterID]--
			f.mu.Unlock()
		})
	}
}

func (f *fakeClusterProvider) GetClusterPrefs(clusterID string) (store.K8sCluster, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	p, ok := f.prefs[clusterID]
	return p, ok
}

func TestDeltaBatcherCoalesceMaxItemsAndBackpressure(t *testing.T) {
	// 1. Coalescing within window.
	b := NewDeltaBatcher(BatcherOptions{Window: 30 * time.Millisecond})
	defer b.Close()

	b.EnqueueAdded(types.CompactItem{UID: "u1", Name: "one", Status: "Pending"})
	b.EnqueueModified(types.CompactItem{UID: "u1", Name: "one", Status: "Running"})
	b.EnqueueAdded(types.CompactItem{UID: "u2", Name: "two", Status: "Pending"})
	b.EnqueueDeleted("u2") // Added then deleted in same window -> net no-op.
	b.EnqueueModified(types.CompactItem{UID: "u3", Name: "three"})
	b.EnqueueDeleted("u3") // Modified then deleted -> deleted only.

	select {
	case frame := <-b.Channel():
		if len(frame.Added) != 1 || frame.Added[0].UID != "u1" || frame.Added[0].Status != "Running" {
			t.Fatalf("unexpected Added: %+v", frame.Added)
		}
		if len(frame.Modified) != 0 {
			t.Fatalf("expected 0 Modified, got %+v", frame.Modified)
		}
		if len(frame.DeletedUIDs) != 1 || frame.DeletedUIDs[0] != "u3" {
			t.Fatalf("expected DeletedUIDs=[u3], got %+v", frame.DeletedUIDs)
		}
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for coalesced delta")
	}

	// 2. Chunking max 500 items/frame.
	bChunk := NewDeltaBatcher(BatcherOptions{Window: 25 * time.Millisecond, MaxItemsPerFrame: DefaultMaxItemsPerFrame})
	defer bChunk.Close()
	for i := 0; i < 1150; i++ {
		bChunk.EnqueueAdded(types.CompactItem{UID: fmt.Sprintf("uid-%04d", i), Name: fmt.Sprintf("p-%04d", i)})
	}
	var totalAdded int
	var frames int
	deadline := time.After(2 * time.Second)
	for totalAdded < 1150 {
		select {
		case f := <-bChunk.Channel():
			frames++
			if len(f.Added) > 500 {
				t.Fatalf("frame exceeded 500 items: %d", len(f.Added))
			}
			totalAdded += len(f.Added)
		case <-deadline:
			t.Fatalf("timed out waiting for chunked frames (got %d items in %d frames)", totalAdded, frames)
		}
	}
	if frames != 3 {
		t.Fatalf("expected 3 frames for 1150 items, got %d", frames)
	}

	// 3. Default cap=256 and overflow backpressure behavior.
	bDef := NewDeltaBatcher(BatcherOptions{})
	if cap(bDef.Channel()) != 256 {
		t.Fatalf("expected default channel cap 256, got %d", cap(bDef.Channel()))
	}
	bDef.Close()

	bSmall := NewDeltaBatcher(BatcherOptions{Window: 10 * time.Millisecond, MaxItemsPerFrame: 1, ChannelCap: 4})
	defer bSmall.Close()
	// Enqueue 20 distinct items without reading so ChannelCap=4 overflows.
	for i := 0; i < 20; i++ {
		bSmall.EnqueueAdded(types.CompactItem{UID: fmt.Sprintf("bp-%02d", i), Name: fmt.Sprintf("bp-%02d", i)})
	}
	time.Sleep(60 * time.Millisecond)
	if bSmall.DroppedCount() == 0 {
		t.Fatalf("expected non-zero DroppedCount on overflow")
	}
	var sawBackpressure bool
	for {
		select {
		case f := <-bSmall.Channel():
			if f.RelistRequired && f.Reason == "backpressure" {
				sawBackpressure = true
			}
		default:
			goto doneDrain
		}
	}
doneDrain:
	if !sawBackpressure {
		t.Fatalf("expected relist_required frame with reason=backpressure on overflow")
	}
}

func TestProjectCompactItemAll12CoreTypesAndSecretMasking(t *testing.T) {
	cases := []struct {
		gvr        types.GVR
		obj        map[string]any
		wantStatus string
		check      func(t *testing.T, item types.CompactItem)
	}{
		{
			gvr: types.GVR{Version: "v1", Resource: "nodes"},
			obj: map[string]any{
				"apiVersion": "v1", "kind": "Node",
				"metadata": map[string]any{"name": "n1", "uid": "u-node", "labels": map[string]any{"node-role.kubernetes.io/control-plane": ""}},
				"status": map[string]any{
					"conditions": []any{map[string]any{"type": "Ready", "status": "True"}},
					"nodeInfo":   map[string]any{"kubeletVersion": "v1.31.0"},
					"addresses":  []any{map[string]any{"type": "InternalIP", "address": "10.0.0.1"}},
					"capacity":   map[string]any{"cpu": "4", "memory": "16Gi"},
				},
				"spec": map[string]any{
					"taints": []any{map[string]any{"key": "dedicated", "effect": "NoSchedule"}},
				},
			},
			wantStatus: "Ready",
			check: func(t *testing.T, item types.CompactItem) {
				if item.Summary["kubeletVersion"] != "v1.31.0" || item.Summary["internalIP"] != "10.0.0.1" ||
					item.Summary["cpuCapacity"] != "4" || item.Summary["memoryCapacity"] != "16Gi" ||
					item.Summary["taintsCount"] != 1 {
					t.Fatalf("unexpected node summary alignment: %+v", item.Summary)
				}
			},
		},
		{
			gvr: types.GVR{Version: "v1", Resource: "namespaces", Namespaced: false},
			obj: map[string]any{
				"apiVersion": "v1", "kind": "Namespace",
				"metadata": map[string]any{"name": "prod", "uid": "u-ns"},
				"status":   map[string]any{"phase": "Active"},
			},
			wantStatus: "Active",
		},
		{
			gvr: types.GVR{Version: "v1", Resource: "events", Namespaced: true},
			obj: map[string]any{
				"apiVersion": "v1", "kind": "Event",
				"metadata":       map[string]any{"name": "ev1", "namespace": "default", "uid": "u-ev"},
				"type":           "Warning",
				"reason":         "BackOff",
				"message":        "Back-off restarting failed container",
				"involvedObject": map[string]any{"kind": "Pod", "name": "api-1"},
				"lastTimestamp":  "2026-12-15T01:02:03Z",
			},
			wantStatus: "Warning",
			check: func(t *testing.T, item types.CompactItem) {
				for _, k := range []string{"type", "reason", "message", "count", "involvedObject", "involvedKind", "involvedName", "objectName", "source", "lastTimestamp", "lastSeen"} {
					if _, ok := item.Summary[k]; !ok {
						t.Fatalf("event summary missing key %q: %+v", k, item.Summary)
					}
				}
				if item.Summary["involvedKind"] != "Pod" || item.Summary["involvedName"] != "api-1" ||
					item.Summary["objectName"] != "api-1" || item.Summary["lastSeen"] != "2026-12-15T01:02:03Z" {
					t.Fatalf("unexpected event summary values: %+v", item.Summary)
				}
			},
		},
		{
			gvr: types.GVR{Version: "v1", Resource: "pods", Namespaced: true},
			obj: map[string]any{
				"apiVersion": "v1", "kind": "Pod",
				"metadata": map[string]any{
					"name": "web-0", "namespace": "default", "uid": "u-pod",
					"ownerReferences": []any{map[string]any{"kind": "ReplicaSet", "name": "web-rs", "controller": true}},
				},
				"spec": map[string]any{
					"nodeName":   "n1",
					"containers": []any{map[string]any{"name": "app"}},
				},
				"status": map[string]any{
					"phase": "Running",
					"containerStatuses": []any{
						map[string]any{
							"name":         "app",
							"ready":        false,
							"restartCount": int64(4),
							"state":        map[string]any{"waiting": map[string]any{"reason": "CrashLoopBackOff"}},
						},
					},
				},
			},
			wantStatus: "CrashLoopBackOff",
			check: func(t *testing.T, item types.CompactItem) {
				if item.Summary["controlledBy"] != "ReplicaSet/web-rs" {
					t.Fatalf("expected controlledBy ReplicaSet/web-rs, got %v", item.Summary["controlledBy"])
				}
			},
		},
		{
			gvr: types.GVR{Group: "apps", Version: "v1", Resource: "deployments", Namespaced: true},
			obj: map[string]any{
				"apiVersion": "apps/v1", "kind": "Deployment",
				"metadata": map[string]any{"name": "api", "namespace": "default", "uid": "u-dep"},
				"spec":     map[string]any{"replicas": int64(3)},
				"status":   map[string]any{"readyReplicas": int64(3), "updatedReplicas": int64(3), "availableReplicas": int64(3)},
			},
			wantStatus: "Available",
		},
		{
			gvr: types.GVR{Group: "apps", Version: "v1", Resource: "statefulsets", Namespaced: true},
			obj: map[string]any{
				"apiVersion": "apps/v1", "kind": "StatefulSet",
				"metadata": map[string]any{"name": "db", "namespace": "default", "uid": "u-sts"},
				"spec":     map[string]any{"replicas": int64(2), "serviceName": "db-headless"},
				"status":   map[string]any{"readyReplicas": int64(2)},
			},
			wantStatus: "Ready",
		},
		{
			gvr: types.GVR{Group: "apps", Version: "v1", Resource: "daemonsets", Namespaced: true},
			obj: map[string]any{
				"apiVersion": "apps/v1", "kind": "DaemonSet",
				"metadata": map[string]any{"name": "agent", "namespace": "kube-system", "uid": "u-ds"},
				"status":   map[string]any{"desiredNumberScheduled": int64(3), "numberReady": int64(3)},
			},
			wantStatus: "Ready",
		},
		{
			gvr: types.GVR{Group: "batch", Version: "v1", Resource: "jobs", Namespaced: true},
			obj: map[string]any{
				"apiVersion": "batch/v1", "kind": "Job",
				"metadata": map[string]any{"name": "migrate", "namespace": "default", "uid": "u-job"},
				"spec":     map[string]any{"completions": int64(1)},
				"status":   map[string]any{"succeeded": int64(1)},
			},
			wantStatus: "Complete",
		},
		{
			gvr: types.GVR{Version: "v1", Resource: "services", Namespaced: true},
			obj: map[string]any{
				"apiVersion": "v1", "kind": "Service",
				"metadata": map[string]any{"name": "web", "namespace": "default", "uid": "u-svc"},
				"spec":     map[string]any{"type": "ClusterIP", "clusterIP": "10.96.0.10", "ports": []any{map[string]any{"port": int64(80)}}},
			},
			wantStatus: "Active",
			check: func(t *testing.T, item types.CompactItem) {
				if item.Summary["clusterIP"] != "10.96.0.10" || item.Summary["externalIP"] == nil {
					t.Fatalf("unexpected service summary alignment: %+v", item.Summary)
				}
			},
		},
		{
			gvr: types.GVR{Group: "networking.k8s.io", Version: "v1", Resource: "ingresses", Namespaced: true},
			obj: map[string]any{
				"apiVersion": "networking.k8s.io/v1", "kind": "Ingress",
				"metadata": map[string]any{"name": "ing", "namespace": "default", "uid": "u-ing"},
				"spec":     map[string]any{"rules": []any{map[string]any{"host": "app.example.com"}}},
				"status":   map[string]any{"loadBalancer": map[string]any{"ingress": []any{map[string]any{"ip": "203.0.113.5"}}}},
			},
			wantStatus: "Active",
			check: func(t *testing.T, item types.CompactItem) {
				lbs, _ := item.Summary["loadBalancers"].([]string)
				if len(lbs) != 1 || lbs[0] != "203.0.113.5" {
					t.Fatalf("unexpected ingress loadBalancers: %+v", item.Summary)
				}
			},
		},
		{
			gvr: types.GVR{Version: "v1", Resource: "configmaps", Namespaced: true},
			obj: map[string]any{
				"apiVersion": "v1", "kind": "ConfigMap",
				"metadata": map[string]any{"name": "cm", "namespace": "default", "uid": "u-cm"},
				"data":     map[string]any{"config.yaml": "key: val"},
			},
			wantStatus: "Active",
		},
		{
			gvr: types.GVR{Version: "v1", Resource: "secrets", Namespaced: true},
			obj: map[string]any{
				"apiVersion": "v1", "kind": "Secret",
				"metadata":   map[string]any{"name": "db-pass", "namespace": "default", "uid": "u-sec"},
				"type":       "Opaque",
				"data":       map[string]any{"password": "SUPER_SECRET_PASSWORD_VALUE"},
				"stringData": map[string]any{"apiKey": "ANOTHER_SECRET_VALUE"},
			},
			wantStatus: "Active",
			check: func(t *testing.T, item types.CompactItem) {
				rawJSON, _ := json.Marshal(item)
				s := string(rawJSON)
				if strings.Contains(s, "SUPER_SECRET_PASSWORD_VALUE") || strings.Contains(s, "ANOTHER_SECRET_VALUE") {
					t.Fatalf("secret value leaked in CompactItem JSON: %s", s)
				}
				if item.Summary["dataMasked"] != true || item.Summary["dataCount"] != 2 {
					t.Fatalf("expected masked secret summary, got %+v", item.Summary)
				}
			},
		},
		{
			gvr: types.GVR{Version: "v1", Resource: "persistentvolumeclaims", Namespaced: true},
			obj: map[string]any{
				"apiVersion": "v1", "kind": "PersistentVolumeClaim",
				"metadata": map[string]any{"name": "data", "namespace": "default", "uid": "u-pvc"},
				"status":   map[string]any{"phase": "Bound", "capacity": map[string]any{"storage": "10Gi"}},
			},
			wantStatus: "Bound",
		},
	}

	for _, tc := range cases {
		u := &unstructured.Unstructured{Object: tc.obj}
		ci := ProjectCompactItem(u, tc.gvr, nil)
		if ci.Status != tc.wantStatus {
			t.Errorf("%s: expected status %q, got %q", tc.gvr.String(), tc.wantStatus, ci.Status)
		}
		if tc.check != nil {
			tc.check(t, ci)
		}
	}
}

func TestCRDRegistryClustersInUseAndJSONPath(t *testing.T) {
	var crdHits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/apis/apiextensions.k8s.io/v1/customresourcedefinitions" {
			if r.URL.Query().Get("watch") == "true" {
				// Keep watch open until client disconnects.
				<-r.Context().Done()
				return
			}
			crdHits.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "apiextensions.k8s.io/v1",
				"kind":       "CustomResourceDefinitionList",
				"metadata":   map[string]any{"resourceVersion": "10"},
				"items": []any{
					map[string]any{
						"apiVersion": "apiextensions.k8s.io/v1",
						"kind":       "CustomResourceDefinition",
						"metadata":   map[string]any{"name": "certificates.cert-manager.io", "uid": "crd-1"},
						"spec": map[string]any{
							"group": "cert-manager.io",
							"scope": "Namespaced",
							"names": map[string]any{
								"plural":     "certificates",
								"singular":   "certificate",
								"kind":       "Certificate",
								"shortNames": []any{"cert"},
							},
							"versions": []any{
								map[string]any{
									"name":    "v1",
									"served":  true,
									"storage": true,
									"additionalPrinterColumns": []any{
										map[string]any{"name": "Ready", "type": "string", "jsonPath": `.status.conditions[?(@.type=="Ready")].status`},
										map[string]any{"name": "Secret", "type": "string", "jsonPath": `.spec.secretName`},
									},
								},
							},
						},
					},
				},
			})
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	cp := newFakeClusterProvider("c1", srv.URL)
	reg := NewCRDRegistry(cp, CRDOptions{TeardownGrace: 60 * time.Millisecond})
	defer reg.Close()

	ctx := context.Background()
	// Not in clustersInUse -> must NOT hit API server.
	crds, err := reg.ListCRDs(ctx, "c1")
	if err != nil || len(crds) != 0 || crdHits.Load() != 0 {
		t.Fatalf("expected 0 CRDs and 0 hits when not in use, got len=%d hits=%d err=%v", len(crds), crdHits.Load(), err)
	}

	release := reg.MarkClusterInUse("c1")
	crds, err = reg.ListCRDs(ctx, "c1")
	if err != nil || len(crds) != 1 || crds[0].Kind != "Certificate" {
		t.Fatalf("expected 1 Certificate CRD, got len=%d err=%v", len(crds), err)
	}

	gvr := types.GVR{Group: "cert-manager.io", Version: "v1", Resource: "certificates", Namespaced: true}
	cols := reg.LookupPrinterColumns("c1", gvr)
	if len(cols) != 2 {
		t.Fatalf("expected 2 printer columns, got %d", len(cols))
	}

	certObj := map[string]any{
		"metadata": map[string]any{
			"name":        "tls-cert",
			"annotations": map[string]any{"cert-manager.io/issuer": "letsencrypt"},
		},
		"spec": map[string]any{
			"secretName": "tls-secret",
			"dnsNames":   []any{"a.example.com", "b.example.com"},
		},
		"status": map[string]any{
			"conditions": []any{
				map[string]any{"type": "Issuing", "status": "False"},
				map[string]any{"type": "Ready", "status": "True"},
			},
		},
	}
	if got := EvaluateJSONPath(certObj, `.status.conditions[?(@.type=="Ready")].status`); got != "True" {
		t.Fatalf("filter jsonPath expected True, got %q", got)
	}
	if got := EvaluateJSONPath(certObj, `.metadata.annotations['cert-manager.io/issuer']`); got != "letsencrypt" {
		t.Fatalf("bracket annotation jsonPath expected letsencrypt, got %q", got)
	}
	if got := EvaluateJSONPath(certObj, `.spec.dnsNames[-1]`); got != "b.example.com" {
		t.Fatalf("negative index jsonPath expected b.example.com, got %q", got)
	}
	if got := EvaluateJSONPath(certObj, `.spec.dnsNames[*]`); got != "a.example.com,b.example.com" {
		t.Fatalf("wildcard jsonPath expected a.example.com,b.example.com, got %q", got)
	}

	ci := ProjectCompactItem(&unstructured.Unstructured{Object: certObj}, gvr, cols)
	colVals, _ := ci.Summary["columns"].(map[string]string)
	if colVals["Ready"] != "True" || colVals["Secret"] != "tls-secret" {
		t.Fatalf("unexpected CRD projected columns: %+v", colVals)
	}
	if ci.Summary["Ready"] != "True" || ci.Summary["Secret"] != "tls-secret" {
		t.Fatalf("expected CRD columns also promoted to top-level summary: %+v", ci.Summary)
	}

	release()
	time.Sleep(100 * time.Millisecond)
	if reg.IsClusterInUse("c1") {
		t.Fatalf("expected c1 removed from clustersInUse after TeardownGrace")
	}
}

func TestMultiplexerRefCount410GoneAndGraceTeardown(t *testing.T) {
	var listCalls atomic.Int32
	var watchCalls atomic.Int32
	var sawBookmarkParam atomic.Bool

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/namespaces/default/pods" {
			http.NotFound(w, r)
			return
		}
		q := r.URL.Query()
		if q.Get("watch") == "true" {
			if q.Get("allowWatchBookmarks") == "true" {
				sawBookmarkParam.Store(true)
			}
			callNum := watchCalls.Add(1)
			w.Header().Set("Content-Type", "application/json")
			flusher, _ := w.(http.Flusher)

			if callNum == 1 {
				// Emit ADDED, BOOKMARK, then 410 Gone Error event.
				events := []string{
					`{"type":"ADDED","object":{"apiVersion":"v1","kind":"Pod","metadata":{"name":"pod-3","namespace":"default","uid":"uid-3","resourceVersion":"11"},"status":{"phase":"Running"}}}`,
					`{"type":"BOOKMARK","object":{"apiVersion":"v1","kind":"Pod","metadata":{"resourceVersion":"12"}}}`,
					`{"type":"ERROR","object":{"apiVersion":"v1","kind":"Status","status":"Failure","reason":"Expired","code":410,"message":"too old resource version"}}`,
				}
				for _, line := range events {
					_, _ = fmt.Fprintln(w, line)
					if flusher != nil {
						flusher.Flush()
					}
					time.Sleep(15 * time.Millisecond)
				}
				return
			}
			// Subsequent watch stays open until cancelled.
			<-r.Context().Done()
			return
		}

		// Paginated List check: page 1 -> continue=p2, page 2 -> final.
		w.Header().Set("Content-Type", "application/json")
		cont := q.Get("continue")
		listCalls.Add(1)
		if cont == "" {
			if q.Get("limit") != "500" {
				t.Errorf("expected limit=500, got %q", q.Get("limit"))
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "v1",
				"kind":       "PodList",
				"metadata":   map[string]any{"resourceVersion": "10", "continue": "p2"},
				"items": []any{
					map[string]any{"apiVersion": "v1", "kind": "Pod", "metadata": map[string]any{"name": "pod-1", "namespace": "default", "uid": "uid-1", "resourceVersion": "9"}, "status": map[string]any{"phase": "Running"}},
				},
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"apiVersion": "v1",
			"kind":       "PodList",
			"metadata":   map[string]any{"resourceVersion": "10"},
			"items": []any{
				map[string]any{"apiVersion": "v1", "kind": "Pod", "metadata": map[string]any{"name": "pod-2", "namespace": "default", "uid": "uid-2", "resourceVersion": "10"}, "status": map[string]any{"phase": "Running"}},
			},
		})
	}))
	defer srv.Close()

	cp := newFakeClusterProvider("c1", srv.URL)
	mux := NewMultiplexer(cp, nil, Options{
		BatchWindow:   20 * time.Millisecond,
		TeardownGrace: 80 * time.Millisecond,
		IdleWatchdog:  5 * time.Second,
	})
	defer mux.Close()

	ctx := context.Background()
	podGVR := types.GVR{Version: "v1", Resource: "pods", Namespaced: true}

	// Subscribe #1
	_, snap1, rv1, ch1, unsub1, err := mux.Subscribe(ctx, "c1", podGVR, []string{"default"})
	if err != nil {
		t.Fatalf("Subscribe 1: %v", err)
	}
	if len(snap1) != 2 || rv1 != "10" {
		t.Fatalf("expected 2 paginated snapshot items at rv=10, got len=%d rv=%q", len(snap1), rv1)
	}

	// Subscribe #2 shares same ref-counted stream
	_, snap2, _, ch2, unsub2, err := mux.Subscribe(ctx, "c1", podGVR, []string{"default"})
	if err != nil {
		t.Fatalf("Subscribe 2: %v", err)
	}
	if len(snap2) < 2 || mux.ActiveStreamCount() != 1 {
		t.Fatalf("expected shared stream count=1, got %d", mux.ActiveStreamCount())
	}

	// Wait for ADDED pod-3 and 410 Gone relist_required on ch1 & ch2.
	var sawRelist bool
	deadline := time.After(3 * time.Second)
	for !sawRelist {
		select {
		case d := <-ch1:
			if d.RelistRequired && d.Reason == "410_gone" {
				sawRelist = true
			}
		case <-deadline:
			t.Fatalf("timed out waiting for 410_gone relist_required")
		}
	}
	// Drain ch2 similarly to verify fan-out.
	var sawRelist2 bool
	deadline2 := time.After(time.Second)
	for !sawRelist2 {
		select {
		case d := <-ch2:
			if d.RelistRequired && d.Reason == "410_gone" {
				sawRelist2 = true
			}
		case <-deadline2:
			t.Fatalf("timed out waiting for 410_gone relist_required on sub 2")
		}
	}

	if !sawBookmarkParam.Load() {
		t.Fatalf("expected allowWatchBookmarks=true on Watch")
	}
	if listCalls.Load() < 4 {
		t.Fatalf("expected initial 2-page list + relist 2-page list (>=4), got %d", listCalls.Load())
	}

	// Unsub #1 keeps stream alive; unsub #2 triggers 80ms grace teardown.
	unsub1()
	if mux.ActiveStreamCount() != 1 {
		t.Fatalf("expected stream active while sub 2 remains")
	}
	unsub2()
	time.Sleep(150 * time.Millisecond)
	if mux.ActiveStreamCount() != 0 {
		t.Fatalf("expected stream torn down after TeardownGrace, got %d", mux.ActiveStreamCount())
	}
}

func TestMultiplexerIdleWatchdogListAndGetResource(t *testing.T) {
	var watchCount atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/namespaces/default/configmaps":
			if r.URL.Query().Get("watch") == "true" {
				watchCount.Add(1)
				w.WriteHeader(http.StatusOK)
				if f, ok := w.(http.Flusher); ok {
					f.Flush()
				}
				<-r.Context().Done()
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "v1",
				"kind":       "ConfigMapList",
				"metadata":   map[string]any{"resourceVersion": "5"},
				"items": []any{
					map[string]any{
						"apiVersion": "v1",
						"kind":       "ConfigMap",
						"metadata":   map[string]any{"name": "app-cfg", "namespace": "default", "uid": "cm-1", "resourceVersion": "5"},
						"data":       map[string]any{"k": "v"},
					},
				},
			})
		case "/api/v1/namespaces/default/configmaps/app-cfg":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "v1",
				"kind":       "ConfigMap",
				"metadata":   map[string]any{"name": "app-cfg", "namespace": "default", "uid": "cm-1", "resourceVersion": "5"},
				"data":       map[string]any{"k": "v"},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cp := newFakeClusterProvider("c1", srv.URL)
	mux := NewMultiplexer(cp, nil, Options{
		BatchWindow:   20 * time.Millisecond,
		IdleWatchdog:  60 * time.Millisecond,
		TeardownGrace: 50 * time.Millisecond,
	})
	defer mux.Close()

	ctx := context.Background()
	cmGVR := types.GVR{Version: "v1", Resource: "configmaps", Namespaced: true}

	items, err := mux.ListResources(ctx, "c1", cmGVR, []string{"default"})
	if err != nil || len(items) != 1 || items[0].Name != "app-cfg" {
		t.Fatalf("ListResources failed: len=%d err=%v", len(items), err)
	}

	rawObj, err := mux.GetResource(ctx, "c1", cmGVR, "default", "app-cfg")
	if err != nil || rawObj.GetName() != "app-cfg" {
		t.Fatalf("GetResource failed: obj=%v err=%v", rawObj, err)
	}

	_, _, _, _, unsub, err := mux.Subscribe(ctx, "c1", cmGVR, []string{"default"})
	if err != nil {
		t.Fatalf("Subscribe: %v", err)
	}
	defer unsub()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if watchCount.Load() >= 2 {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("expected IdleWatchdog to restart watch (>=2 calls), got %d", watchCount.Load())
}

func TestProjectCompactItemExtendedResourceTypes(t *testing.T) {
	cases := []struct {
		gvr        types.GVR
		obj        map[string]any
		wantStatus string
	}{
		{
			gvr:        types.GVR{Group: "batch", Version: "v1", Resource: "cronjobs", Namespaced: true},
			obj:        map[string]any{"metadata": map[string]any{"name": "nightly", "namespace": "default"}, "spec": map[string]any{"schedule": "0 * * * *", "suspend": true}},
			wantStatus: "Suspended",
		},
		{
			gvr:        types.GVR{Group: "apps", Version: "v1", Resource: "replicasets", Namespaced: true},
			obj:        map[string]any{"metadata": map[string]any{"name": "web-rs", "namespace": "default"}, "spec": map[string]any{"replicas": int64(2)}, "status": map[string]any{"readyReplicas": int64(2)}},
			wantStatus: "Ready",
		},
		{
			gvr:        types.GVR{Group: "autoscaling", Version: "v2", Resource: "horizontalpodautoscalers", Namespaced: true},
			obj:        map[string]any{"metadata": map[string]any{"name": "web-hpa", "namespace": "default"}, "spec": map[string]any{"maxReplicas": int64(5)}, "status": map[string]any{"currentReplicas": int64(5)}},
			wantStatus: "AtMax",
		},
		{
			gvr:        types.GVR{Group: "autoscaling", Version: "v1", Resource: "horizontalpodautoscalers", Namespaced: true},
			obj:        map[string]any{"metadata": map[string]any{"name": "api-hpa", "namespace": "default"}, "spec": map[string]any{"maxReplicas": int64(5)}, "status": map[string]any{"currentReplicas": int64(2), "desiredReplicas": int64(2)}},
			wantStatus: "Active",
		},
		{
			gvr:        types.GVR{Group: "policy", Version: "v1", Resource: "poddisruptionbudgets", Namespaced: true},
			obj:        map[string]any{"metadata": map[string]any{"name": "pdb", "namespace": "default"}, "status": map[string]any{"currentHealthy": int64(2), "desiredHealthy": int64(2), "disruptionsAllowed": int64(1)}},
			wantStatus: "Healthy",
		},
		{
			gvr:        types.GVR{Version: "v1", Resource: "resourcequotas", Namespaced: true},
			obj:        map[string]any{"metadata": map[string]any{"name": "rq", "namespace": "default"}, "status": map[string]any{"hard": map[string]any{"pods": "10"}}},
			wantStatus: "Active",
		},
		{
			gvr:        types.GVR{Version: "v1", Resource: "limitranges", Namespaced: true},
			obj:        map[string]any{"metadata": map[string]any{"name": "lr", "namespace": "default"}, "spec": map[string]any{"limits": []any{map[string]any{"type": "Container"}}}},
			wantStatus: "Active",
		},
		{
			gvr:        types.GVR{Version: "v1", Resource: "persistentvolumes"},
			obj:        map[string]any{"metadata": map[string]any{"name": "pv-1"}, "status": map[string]any{"phase": "Bound"}},
			wantStatus: "Bound",
		},
		{
			gvr:        types.GVR{Group: "storage.k8s.io", Version: "v1", Resource: "storageclasses"},
			obj:        map[string]any{"metadata": map[string]any{"name": "fast", "annotations": map[string]any{"storageclass.kubernetes.io/is-default-class": "true"}}, "provisioner": "ebs.csi.aws.com"},
			wantStatus: "Default",
		},
		{
			gvr:        types.GVR{Version: "v1", Resource: "serviceaccounts", Namespaced: true},
			obj:        map[string]any{"metadata": map[string]any{"name": "sa", "namespace": "default"}},
			wantStatus: "Active",
		},
		{
			gvr:        types.GVR{Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "roles", Namespaced: true},
			obj:        map[string]any{"metadata": map[string]any{"name": "r", "namespace": "default"}, "rules": []any{map[string]any{}}},
			wantStatus: "Active",
		},
		{
			gvr:        types.GVR{Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "clusterroles"},
			obj:        map[string]any{"metadata": map[string]any{"name": "cr"}, "rules": []any{map[string]any{}}},
			wantStatus: "Active",
		},
		{
			gvr:        types.GVR{Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "rolebindings", Namespaced: true},
			obj:        map[string]any{"metadata": map[string]any{"name": "rb", "namespace": "default"}, "roleRef": map[string]any{"kind": "Role", "name": "r"}},
			wantStatus: "Active",
		},
		{
			gvr:        types.GVR{Group: "rbac.authorization.k8s.io", Version: "v1", Resource: "clusterrolebindings"},
			obj:        map[string]any{"metadata": map[string]any{"name": "crb"}, "roleRef": map[string]any{"kind": "ClusterRole", "name": "cr"}},
			wantStatus: "Active",
		},
		{
			gvr:        types.GVR{Group: "networking.k8s.io", Version: "v1", Resource: "networkpolicies", Namespaced: true},
			obj:        map[string]any{"metadata": map[string]any{"name": "np", "namespace": "default"}, "spec": map[string]any{"policyTypes": []any{"Ingress"}}},
			wantStatus: "Active",
		},
		{
			gvr:        types.GVR{Group: "networking.k8s.io", Version: "v1", Resource: "ingressclasses"},
			obj:        map[string]any{"metadata": map[string]any{"name": "nginx", "annotations": map[string]any{"ingressclass.kubernetes.io/is-default-class": "true"}}, "spec": map[string]any{"controller": "k8s.io/ingress-nginx"}},
			wantStatus: "Default",
		},
		{
			gvr:        types.GVR{Version: "v1", Resource: "endpoints", Namespaced: true},
			obj:        map[string]any{"metadata": map[string]any{"name": "web", "namespace": "default"}, "subsets": []any{map[string]any{"addresses": []any{map[string]any{"ip": "10.0.0.5"}}, "ports": []any{map[string]any{"port": int64(80)}}}}},
			wantStatus: "Ready",
		},
		{
			gvr:        types.GVR{Group: "discovery.k8s.io", Version: "v1", Resource: "endpointslices", Namespaced: true},
			obj:        map[string]any{"metadata": map[string]any{"name": "web-abc", "namespace": "default"}, "addressType": "IPv4", "endpoints": []any{map[string]any{"addresses": []any{"10.0.0.5"}, "conditions": map[string]any{"ready": true}}}},
			wantStatus: "Ready",
		},
	}

	for _, tc := range cases {
		ci := ProjectCompactItem(&unstructured.Unstructured{Object: tc.obj}, tc.gvr, nil)
		if ci.Status != tc.wantStatus {
			t.Errorf("%s: expected status %q, got %q (summary=%+v)", tc.gvr.String(), tc.wantStatus, ci.Status, ci.Summary)
		}
		if len(ci.Summary) == 0 {
			t.Errorf("%s: expected non-empty summary", tc.gvr.String())
		}
	}
}

func TestListResourcesWithOptionsPassesSelectors(t *testing.T) {
	var gotField, gotLabel string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		gotField = r.URL.Query().Get("fieldSelector")
		gotLabel = r.URL.Query().Get("labelSelector")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"apiVersion": "v1",
			"kind":       "PodList",
			"metadata":   map[string]any{"resourceVersion": "1"},
			"items":      []any{},
		})
	}))
	defer srv.Close()

	cp := newFakeClusterProvider("c1", srv.URL)
	mux := NewMultiplexer(cp, nil, Options{})
	defer mux.Close()

	_, err := mux.ListResourcesWithOptions(
		context.Background(),
		"c1",
		types.GVR{Version: "v1", Resource: "pods", Namespaced: true},
		[]string{"default"},
		"spec.nodeName=node-1",
		"app=web",
	)
	if err != nil {
		t.Fatalf("ListResourcesWithOptions: %v", err)
	}
	if gotField != "spec.nodeName=node-1" || gotLabel != "app=web" {
		t.Fatalf("expected selectors forwarded, got field=%q label=%q", gotField, gotLabel)
	}
}

func TestProjectSecretStripsSensitiveAnnotationsAndEnrichesSummaries(t *testing.T) {
	rawAnnotations := map[string]any{
		"kubectl.kubernetes.io/last-applied-configuration": `{"data":{"password":"c2VjcmV0"}}`,
		"custom/Last-Applied-Backup":                       "sensitive",
		"kubernetes.io/token-secret.name":                  "sa-tok",
		"app.kubernetes.io/managed-by":                     "Helm",
	}
	secObj := &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "v1",
			"kind":       "Secret",
			"metadata": map[string]any{
				"name":        "sec-ann",
				"namespace":   "default",
				"uid":         "sec-uid",
				"annotations": rawAnnotations,
			},
			"data": map[string]any{"password": "c2VjcmV0"},
		},
	}
	ci := ProjectCompactItem(secObj, types.GVR{Version: "v1", Resource: "secrets", Namespaced: true}, nil)
	if _, ok := ci.Annotations["kubectl.kubernetes.io/last-applied-configuration"]; ok {
		t.Fatalf("expected last-applied-configuration stripped: %+v", ci.Annotations)
	}
	if _, ok := ci.Annotations["custom/Last-Applied-Backup"]; ok {
		t.Fatalf("expected last-applied annotation stripped: %+v", ci.Annotations)
	}
	if _, ok := ci.Annotations["kubernetes.io/token-secret.name"]; ok {
		t.Fatalf("expected token-secret annotation stripped: %+v", ci.Annotations)
	}
	if ci.Annotations["app.kubernetes.io/managed-by"] != "Helm" {
		t.Fatalf("expected safe annotation preserved: %+v", ci.Annotations)
	}
	// Original object annotations must remain unmutated
	if _, ok := rawAnnotations["kubectl.kubernetes.io/last-applied-configuration"]; !ok {
		t.Fatalf("expected original object annotations not mutated")
	}

	// Pod summary enrichment: ports, pvcNames, restarting (via initContainer lastState.terminated), containers, ownerRefs
	podObj := &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "v1",
			"kind":       "Pod",
			"metadata": map[string]any{
				"name": "p1", "namespace": "default", "uid": "p-uid",
				"ownerReferences": []any{map[string]any{"kind": "ReplicaSet", "name": "rs-1", "uid": "rs-uid", "controller": true}},
			},
			"spec": map[string]any{
				"containers": []any{
					map[string]any{
						"name":  "app",
						"ports": []any{map[string]any{"name": "http", "containerPort": int64(8080), "protocol": "TCP"}},
					},
				},
				"volumes": []any{
					map[string]any{"name": "data", "persistentVolumeClaim": map[string]any{"claimName": "pvc-data"}},
				},
			},
			"status": map[string]any{
				"phase": "Running",
				"initContainerStatuses": []any{
					map[string]any{
						"name":         "init",
						"restartCount": int64(0),
						"lastState":    map[string]any{"terminated": map[string]any{"exitCode": int64(1)}},
					},
				},
			},
		},
	}
	podCI := ProjectCompactItem(podObj, types.GVR{Version: "v1", Resource: "pods", Namespaced: true}, nil)
	if podCI.Summary["restarting"] != true {
		t.Fatalf("expected restarting=true when initContainer has lastState.terminated, got %+v", podCI.Summary)
	}
	pvcNames, _ := podCI.Summary["pvcNames"].([]string)
	if len(pvcNames) != 1 || pvcNames[0] != "pvc-data" {
		t.Fatalf("expected pvcNames=[pvc-data], got %+v", podCI.Summary["pvcNames"])
	}
	podPorts, _ := podCI.Summary["ports"].([]map[string]any)
	if len(podPorts) != 1 || podPorts[0]["containerPort"] != int64(8080) || podPorts[0]["name"] != "http" {
		t.Fatalf("expected pod ports summary, got %+v", podCI.Summary["ports"])
	}
	podOwners, _ := podCI.Summary["ownerRefs"].([]map[string]string)
	if len(podOwners) != 1 || podOwners[0]["uid"] != "rs-uid" {
		t.Fatalf("expected pod ownerRefs summary, got %+v", podCI.Summary["ownerRefs"])
	}

	// Service summary enrichment: structured ports with targetPort
	svcObj := &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "v1", "kind": "Service",
			"metadata": map[string]any{"name": "svc-1", "namespace": "default", "uid": "svc-uid"},
			"spec": map[string]any{
				"ports": []any{map[string]any{"name": "web", "port": int64(80), "targetPort": int64(8080), "protocol": "TCP"}},
			},
		},
	}
	svcCI := ProjectCompactItem(svcObj, types.GVR{Version: "v1", Resource: "services", Namespaced: true}, nil)
	svcPorts, _ := svcCI.Summary["ports"].([]map[string]any)
	if len(svcPorts) != 1 || svcPorts[0]["port"] != int64(80) || svcPorts[0]["targetPort"] != int64(8080) {
		t.Fatalf("expected structured service ports, got %+v", svcCI.Summary["ports"])
	}

	// Job summary enrichment: ownerRefs
	jobObj := &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "batch/v1", "kind": "Job",
			"metadata": map[string]any{
				"name": "j-1", "namespace": "default", "uid": "j-uid",
				"ownerReferences": []any{map[string]any{"kind": "CronJob", "name": "cj-1", "uid": "cj-uid"}},
			},
		},
	}
	jobCI := ProjectCompactItem(jobObj, types.GVR{Group: "batch", Version: "v1", Resource: "jobs", Namespaced: true}, nil)
	jobOwners, _ := jobCI.Summary["ownerRefs"].([]map[string]string)
	if len(jobOwners) != 1 || jobOwners[0]["kind"] != "CronJob" || jobOwners[0]["name"] != "cj-1" {
		t.Fatalf("expected job ownerRefs summary, got %+v", jobCI.Summary["ownerRefs"])
	}
}

func TestMultiplexerConcurrentColdStartSubscribeBarrierAndFailureCleanup(t *testing.T) {
	gateCh := make(chan struct{})
	var listCalls atomic.Int32
	var failList atomic.Bool

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Query().Get("watch") == "true" {
			if fl, ok := w.(http.Flusher); ok {
				fl.Flush()
			}
			<-r.Context().Done()
			return
		}
		listCalls.Add(1)
		<-gateCh
		if failList.Load() {
			http.Error(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","code":500}`, http.StatusInternalServerError)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"apiVersion": "v1",
			"kind":       "PodList",
			"metadata":   map[string]any{"resourceVersion": "77"},
			"items": []map[string]any{{
				"apiVersion": "v1",
				"kind":       "Pod",
				"metadata":   map[string]any{"name": "p1", "namespace": "default", "uid": "pod-1"},
			}},
		})
	}))
	defer srv.Close()

	cp := newFakeClusterProvider("c1", srv.URL)
	mux := NewMultiplexer(cp, nil, Options{})
	defer mux.Close()

	gvr := types.GVR{Version: "v1", Resource: "pods", Namespaced: true}
	type subRes struct {
		snap []types.CompactItem
		rv   string
		unsub func()
		err  error
	}
	resCh := make(chan subRes, 2)
	for i := 0; i < 2; i++ {
		go func() {
			_, snap, rv, _, unsub, err := mux.Subscribe(context.Background(), "c1", gvr, []string{"default"})
			resCh <- subRes{snap: snap, rv: rv, unsub: unsub, err: err}
		}()
	}

	// Give both goroutines a moment to hit Subscribe; second must block on initDone until gateCh closes
	time.Sleep(40 * time.Millisecond)
	close(gateCh)

	for i := 0; i < 2; i++ {
		r := <-resCh
		if r.err != nil {
			t.Fatalf("concurrent Subscribe %d failed: %v", i, r.err)
		}
		if r.rv != "77" || len(r.snap) != 1 || r.snap[0].Name != "p1" {
			t.Fatalf("concurrent Subscribe %d missed snapshot: rv=%q snap=%+v", i, r.rv, r.snap)
		}
		r.unsub()
	}
	if listCalls.Load() != 1 {
		t.Fatalf("expected single list call shared across cold-start subscribers, got %d", listCalls.Load())
	}

	// Failed cold-start cleans up stream entry cleanly
	failList.Store(true)
	_, _, _, _, _, err := mux.Subscribe(context.Background(), "c1", gvr, []string{"kube-system"})
	if err == nil {
		t.Fatalf("expected error on failed cold-start list")
	}
	if mux.ActiveStreamCount() != 1 { // only the closed-grace default stream remains
		t.Fatalf("expected failed stream entry removed, ActiveStreamCount=%d", mux.ActiveStreamCount())
	}
}

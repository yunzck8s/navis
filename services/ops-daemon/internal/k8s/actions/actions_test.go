package actions

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	dynfake "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/rest"
	k8stesting "k8s.io/client-go/testing"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

type fakeClusterProvider struct {
	restCfg   *rest.Config
	clientset kubernetes.Interface
	dynClient dynamic.Interface
}

func (f *fakeClusterProvider) GetClusterConfig(_ context.Context, _ string) (*rest.Config, kubernetes.Interface, dynamic.Interface, error) {
	return f.restCfg, f.clientset, f.dynClient, nil
}

func (f *fakeClusterProvider) GetClusterSummary(clusterID string) (types.ClusterSummary, bool) {
	return types.ClusterSummary{ID: clusterID, Name: "test", Status: types.ClusterStatusAccessGranted}, true
}

func (f *fakeClusterProvider) ListClusterSummaries() []types.ClusterSummary { return nil }
func (f *fakeClusterProvider) MarkClusterUsed(_ string) func()             { return func() {} }
func (f *fakeClusterProvider) GetClusterPrefs(_ string) (store.K8sCluster, bool) {
	return store.K8sCluster{}, false
}

func TestMutatorScaleRestartDeleteForceDeleteFinalize(t *testing.T) {
	var mu sync.Mutex
	scaleReplicas := int64(2)
	var sawRestartPatch bool
	var sawForceDeleteZero bool
	var sawFinalizeNull bool

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		mu.Lock()
		defer mu.Unlock()

		switch {
		case r.URL.Path == "/apis/apps/v1/namespaces/default/deployments/web/scale" && r.Method == http.MethodGet:
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "autoscaling/v1",
				"kind":       "Scale",
				"metadata":   map[string]any{"name": "web", "namespace": "default"},
				"spec":       map[string]any{"replicas": scaleReplicas},
			})
		case r.URL.Path == "/apis/apps/v1/namespaces/default/deployments/web/scale" && r.Method == http.MethodPut:
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			spec := body["spec"].(map[string]any)
			scaleReplicas = int64(spec["replicas"].(float64))
			_ = json.NewEncoder(w).Encode(body)
		case r.URL.Path == "/apis/apps/v1/namespaces/default/deployments/web" && r.Method == http.MethodPatch:
			raw, _ := io.ReadAll(r.Body)
			if strings.Contains(string(raw), "restartedAt") {
				sawRestartPatch = true
			}
			if strings.Contains(string(raw), `"finalizers":null`) {
				sawFinalizeNull = true
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "apps/v1",
				"kind":       "Deployment",
				"metadata":   map[string]any{"name": "web", "namespace": "default"},
			})
		case r.URL.Path == "/apis/apps/v1/namespaces/default/deployments/web" && r.Method == http.MethodDelete:
			raw, _ := io.ReadAll(r.Body)
			if strings.Contains(string(raw), `"gracePeriodSeconds":0`) || r.URL.Query().Get("gracePeriodSeconds") == "0" {
				sawForceDeleteZero = true
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"kind": "Status", "apiVersion": "v1", "status": "Success"})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cfg := &rest.Config{Host: srv.URL}
	cs, _ := kubernetes.NewForConfig(cfg)
	dyn, _ := dynamic.NewForConfig(cfg)
	mut := NewMutator(&fakeClusterProvider{restCfg: cfg, clientset: cs, dynClient: dyn})

	replicas := int32(5)
	res, err := mut.Execute(context.Background(), types.ActionRequest{
		ClusterID: "c1",
		Action:    "scale",
		GVR:       "apps/v1/deployments",
		Namespace: "default",
		Name:      "web",
		Replicas:  &replicas,
	})
	if err != nil || !res.OK {
		t.Fatalf("scale failed: res=%+v err=%v", res, err)
	}
	if scaleReplicas != 5 {
		t.Fatalf("expected scaleReplicas=5, got %d", scaleReplicas)
	}

	res, err = mut.Execute(context.Background(), types.ActionRequest{
		ClusterID: "c1",
		Action:    "restart",
		GVR:       "apps/v1/deployments",
		Namespace: "default",
		Name:      "web",
	})
	if err != nil || !res.OK || !sawRestartPatch {
		t.Fatalf("restart failed: res=%+v err=%v saw=%v", res, err, sawRestartPatch)
	}

	res, err = mut.Execute(context.Background(), types.ActionRequest{
		ClusterID: "c1",
		Action:    "force_finalize",
		GVR:       "apps/v1/deployments",
		Namespace: "default",
		Name:      "web",
	})
	if err != nil || !res.OK || !sawFinalizeNull {
		t.Fatalf("force_finalize failed: res=%+v err=%v saw=%v", res, err, sawFinalizeNull)
	}

	res, err = mut.Execute(context.Background(), types.ActionRequest{
		ClusterID: "c1",
		Action:    "force_delete",
		GVR:       "apps/v1/deployments",
		Namespace: "default",
		Name:      "web",
	})
	if err != nil || !res.OK || !sawForceDeleteZero {
		t.Fatalf("force_delete failed: res=%+v err=%v saw=%v", res, err, sawForceDeleteZero)
	}

	res, err = mut.Execute(context.Background(), types.ActionRequest{
		ClusterID: "c1",
		Action:    "delete",
		GVR:       "apps/v1/deployments",
		Namespace: "default",
		Name:      "web",
	})
	if err != nil || !res.OK {
		t.Fatalf("delete failed: res=%+v err=%v", res, err)
	}
}

func TestMutatorCordonUncordonAndDrainWithPDB(t *testing.T) {
	isCtrl := true
	cs := fake.NewSimpleClientset(
		&corev1.Node{ObjectMeta: metav1.ObjectMeta{Name: "node-1"}},
		&corev1.Pod{
			ObjectMeta: metav1.ObjectMeta{Name: "app-pod", Namespace: "default"},
			Spec:       corev1.PodSpec{NodeName: "node-1"},
			Status:     corev1.PodStatus{Phase: corev1.PodRunning},
		},
		&corev1.Pod{
			ObjectMeta: metav1.ObjectMeta{
				Name:      "ds-pod",
				Namespace: "kube-system",
				OwnerReferences: []metav1.OwnerReference{{
					Kind:       "DaemonSet",
					Name:       "fluentbit",
					Controller: &isCtrl,
				}},
			},
			Spec:   corev1.PodSpec{NodeName: "node-1"},
			Status: corev1.PodStatus{Phase: corev1.PodRunning},
		},
		&corev1.Pod{
			ObjectMeta: metav1.ObjectMeta{
				Name:        "mirror-pod",
				Namespace:   "kube-system",
				Annotations: map[string]string{corev1.MirrorPodAnnotationKey: "hash"},
			},
			Spec:   corev1.PodSpec{NodeName: "node-1"},
			Status: corev1.PodStatus{Phase: corev1.PodRunning},
		},
	)

	var evictAttempts atomic.Int32
	cs.PrependReactor("create", "pods", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if action.GetSubresource() == "eviction" {
			n := evictAttempts.Add(1)
			if n == 1 {
				return true, nil, apierrors.NewTooManyRequests("PDB blocked", 1)
			}
			return true, action.(k8stesting.CreateAction).GetObject(), nil
		}
		return false, nil, nil
	})

	scheme := runtime.NewScheme()
	_ = appsv1.AddToScheme(scheme)
	dyn := dynfake.NewSimpleDynamicClient(scheme)
	mut := NewMutator(&fakeClusterProvider{clientset: cs, dynClient: dyn})
	mut.evictRetryInterval = 15 * time.Millisecond

	// Cordon & Uncordon
	if _, err := mut.Cordon(context.Background(), types.ActionRequest{ClusterID: "c1", Name: "node-1"}); err != nil {
		t.Fatalf("Cordon: %v", err)
	}
	n, _ := cs.CoreV1().Nodes().Get(context.Background(), "node-1", metav1.GetOptions{})
	if !n.Spec.Unschedulable {
		t.Fatalf("expected node-1 cordoned")
	}
	if _, err := mut.Uncordon(context.Background(), types.ActionRequest{ClusterID: "c1", Name: "node-1"}); err != nil {
		t.Fatalf("Uncordon: %v", err)
	}
	n, _ = cs.CoreV1().Nodes().Get(context.Background(), "node-1", metav1.GetOptions{})
	if n.Spec.Unschedulable {
		t.Fatalf("expected node-1 uncordoned")
	}

	// Drain without IgnoreDaemonSets fails
	if _, err := mut.Drain(context.Background(), types.ActionRequest{ClusterID: "c1", Name: "node-1"}); err == nil {
		t.Fatalf("expected drain to fail when DaemonSet pod not ignored")
	}

	// Drain with IgnoreDaemonSets retries past 429 PDB and evicts 1 pod
	gp := int64(10)
	res, err := mut.Drain(context.Background(), types.ActionRequest{
		ClusterID:          "c1",
		Name:               "node-1",
		IgnoreDaemonSets:   true,
		GracePeriodSeconds: &gp,
	})
	if err != nil || !res.OK {
		t.Fatalf("Drain failed: res=%+v err=%v", res, err)
	}
	if res.EvictedPods == nil || *res.EvictedPods != 1 {
		t.Fatalf("expected 1 evicted pod, got %v", res.EvictedPods)
	}
	if evictAttempts.Load() < 2 {
		t.Fatalf("expected PDB 429 retry, got attempts=%d", evictAttempts.Load())
	}

	// Drain respects context cancellation on persistent 429
	cs.PrependReactor("create", "pods", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if action.GetSubresource() == "eviction" {
			return true, nil, apierrors.NewTooManyRequests("always blocked", 1)
		}
		return false, nil, nil
	})
	cancelCtx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
	defer cancel()
	if _, err := mut.Drain(cancelCtx, types.ActionRequest{
		ClusterID:        "c1",
		Name:             "node-1",
		IgnoreDaemonSets: true,
	}); err == nil {
		t.Fatalf("expected drain to abort on context deadline")
	}
}

func TestApplierSsaDiffAndApplyYAML(t *testing.T) {
	var sawDryRunAll atomic.Bool
	var sawFieldManager atomic.Bool
	var liveExists atomic.Bool
	liveExists.Store(true)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/api":
			_ = json.NewEncoder(w).Encode(metav1.APIVersions{Versions: []string{"v1"}})
		case r.URL.Path == "/api/v1":
			_ = json.NewEncoder(w).Encode(metav1.APIResourceList{
				GroupVersion: "v1",
				APIResources: []metav1.APIResource{
					{Name: "configmaps", Namespaced: true, Kind: "ConfigMap"},
				},
			})
		case r.URL.Path == "/api/v1/namespaces/default/configmaps/app-cfg" && r.Method == http.MethodGet:
			if !liveExists.Load() {
				http.Error(w, `{"kind":"Status","apiVersion":"v1","status":"Failure","reason":"NotFound","code":404}`, http.StatusNotFound)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "v1",
				"kind":       "ConfigMap",
				"metadata": map[string]any{
					"name":            "app-cfg",
					"namespace":       "default",
					"resourceVersion": "10",
					"managedFields":   []any{map[string]any{"manager": "kubectl"}},
				},
				"data": map[string]any{"LOG_LEVEL": "info"},
			})
		case r.URL.Path == "/api/v1/namespaces/default/configmaps/app-cfg" && r.Method == http.MethodPatch:
			q := r.URL.Query()
			if q.Get("fieldManager") == "navis" {
				sawFieldManager.Store(true)
			}
			if len(q["dryRun"]) == 1 && q["dryRun"][0] == "All" {
				sawDryRunAll.Store(true)
			}
			if q.Get("fieldManager") == "conflict-test" {
				w.WriteHeader(http.StatusConflict)
				_ = json.NewEncoder(w).Encode(metav1.Status{
					TypeMeta: metav1.TypeMeta{APIVersion: "v1", Kind: "Status"},
					Status:   metav1.StatusFailure,
					Reason:   metav1.StatusReasonConflict,
					Code:     http.StatusConflict,
					Message:  "Apply failed with 1 conflict",
					Details: &metav1.StatusDetails{
						Causes: []metav1.StatusCause{{Field: ".data.LOG_LEVEL", Message: "conflict with kubectl"}},
					},
				})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "v1",
				"kind":       "ConfigMap",
				"metadata": map[string]any{
					"name":            "app-cfg",
					"namespace":       "default",
					"resourceVersion": "11",
					"managedFields":   []any{map[string]any{"manager": "navis"}},
				},
				"data": map[string]any{"LOG_LEVEL": "debug"},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cfg := &rest.Config{Host: srv.URL}
	cs, _ := kubernetes.NewForConfig(cfg)
	dyn, _ := dynamic.NewForConfig(cfg)
	applier := NewApplier(&fakeClusterProvider{restCfg: cfg, clientset: cs, dynClient: dyn})

	manifest := `apiVersion: v1
kind: ConfigMap
metadata:
  name: app-cfg
  namespace: default
data:
  LOG_LEVEL: debug
`

	// 1. SSA Diff strips managedFields by default and produces unified diff
	diffRes, err := applier.SsaDiff(context.Background(), types.SsaDiffRequest{
		ClusterID: "c1",
		YAML:      manifest,
	})
	if err != nil {
		t.Fatalf("SsaDiff: %v", err)
	}
	if !sawDryRunAll.Load() || !sawFieldManager.Load() {
		t.Fatalf("expected dryRun=All and fieldManager=navis")
	}
	if diffRes.IsNewResource {
		t.Fatalf("expected IsNewResource=false")
	}
	if strings.Contains(diffRes.BeforeYAML, "managedFields") || strings.Contains(diffRes.AfterYAML, "managedFields") {
		t.Fatalf("expected managedFields stripped by default")
	}
	if !strings.Contains(diffRes.UnifiedDiff, "-  LOG_LEVEL: info") || !strings.Contains(diffRes.UnifiedDiff, "+  LOG_LEVEL: debug") {
		t.Fatalf("unexpected unified diff:\n%s", diffRes.UnifiedDiff)
	}

	// 2. IncludeManagedFields=true keeps managedFields
	diffWithMF, err := applier.SsaDiff(context.Background(), types.SsaDiffRequest{
		ClusterID:            "c1",
		YAML:                 manifest,
		IncludeManagedFields: true,
	})
	if err != nil {
		t.Fatalf("SsaDiff IncludeManagedFields: %v", err)
	}
	if !strings.Contains(diffWithMF.AfterYAML, "managedFields") {
		t.Fatalf("expected managedFields preserved when IncludeManagedFields=true")
	}

	// 3. Conflict handling populates Conflicts instead of failing
	conflictRes, err := applier.SsaDiff(context.Background(), types.SsaDiffRequest{
		ClusterID:    "c1",
		YAML:         manifest,
		FieldManager: "conflict-test",
	})
	if err != nil {
		t.Fatalf("SsaDiff conflict: %v", err)
	}
	if len(conflictRes.Conflicts) == 0 || !strings.Contains(conflictRes.Conflicts[0], ".data.LOG_LEVEL") {
		t.Fatalf("expected conflict cause recorded, got %+v", conflictRes.Conflicts)
	}

	// 4. Real ApplyYAML
	applyRes, err := applier.ApplyYAML(context.Background(), types.ApplyYamlRequest{
		ClusterID: "c1",
		YAML:      manifest,
	})
	if err != nil || !applyRes.OK {
		t.Fatalf("ApplyYAML failed: res=%+v err=%v", applyRes, err)
	}
	if len(applyRes.AppliedResources) != 1 || applyRes.AppliedResources[0].Action != "updated" {
		t.Fatalf("unexpected appliedResources: %+v", applyRes.AppliedResources)
	}

	// 5. New resource creation
	liveExists.Store(false)
	newApplyRes, err := applier.ApplyYAML(context.Background(), types.ApplyYamlRequest{
		ClusterID: "c1",
		YAML:      manifest,
	})
	if err != nil || !newApplyRes.OK || newApplyRes.AppliedResources[0].Action != "created" {
		t.Fatalf("expected created action, got %+v err=%v", newApplyRes, err)
	}
}

func TestGenerateUnifiedDiffEmptyOnEqual(t *testing.T) {
	if d := GenerateUnifiedDiff("a: 1\n", "a: 1\n", "test"); d != "" {
		t.Fatalf("expected empty diff, got %q", d)
	}
	_ = unstructured.Unstructured{}
	_ = schema.GroupVersionResource{}
}

func TestMutatorEvictCronJobAndRolloutLifecycle(t *testing.T) {
	ctx := context.Background()
	isCtrl := true
	rep2 := int32(2)
	rep1 := int32(1)
	stsData1, _ := json.Marshal(map[string]any{
		"spec": map[string]any{
			"template": map[string]any{
				"spec": map[string]any{
					"containers": []any{map[string]any{"name": "db", "image": "postgres:15"}},
				},
			},
		},
	})
	stsData2, _ := json.Marshal(map[string]any{
		"spec": map[string]any{
			"template": map[string]any{
				"spec": map[string]any{
					"containers": []any{map[string]any{"name": "db", "image": "postgres:16"}},
				},
			},
		},
	})

	var pdbBlocked atomic.Bool
	cs := fake.NewSimpleClientset(
		&corev1.Pod{
			ObjectMeta: metav1.ObjectMeta{Name: "web-pod", Namespace: "default"},
		},
		&batchv1.CronJob{
			ObjectMeta: metav1.ObjectMeta{
				Name:      "very-long-cronjob-name-exceeding-normal-limits-for-testing-63char-cap",
				Namespace: "default",
				UID:       "cj-uid-1",
			},
			Spec: batchv1.CronJobSpec{
				Schedule: "*/5 * * * *",
				JobTemplate: batchv1.JobTemplateSpec{
					ObjectMeta: metav1.ObjectMeta{Labels: map[string]string{"app": "nightly"}},
					Spec: batchv1.JobSpec{
						Template: corev1.PodTemplateSpec{
							Spec: corev1.PodSpec{
								RestartPolicy: corev1.RestartPolicyOnFailure,
								Containers:    []corev1.Container{{Name: "job", Image: "busybox:1.36"}},
							},
						},
					},
				},
			},
		},
		&appsv1.Deployment{
			ObjectMeta: metav1.ObjectMeta{
				Name:        "api",
				Namespace:   "default",
				UID:         "dep-uid-1",
				Annotations: map[string]string{"deployment.kubernetes.io/revision": "2"},
			},
			Spec: appsv1.DeploymentSpec{
				Replicas: &rep2,
				Template: corev1.PodTemplateSpec{
					Spec: corev1.PodSpec{Containers: []corev1.Container{{Name: "api", Image: "nginx:1.27"}}},
				},
			},
		},
		&appsv1.ReplicaSet{
			ObjectMeta: metav1.ObjectMeta{
				Name:              "api-rs1",
				Namespace:         "default",
				CreationTimestamp: metav1.NewTime(time.Unix(1700000100, 0)),
				Annotations: map[string]string{
					"deployment.kubernetes.io/revision": "1",
					"kubernetes.io/change-cause":        "initial deploy",
				},
				OwnerReferences: []metav1.OwnerReference{{
					Kind:       "Deployment",
					Name:       "api",
					UID:        "dep-uid-1",
					Controller: &isCtrl,
				}},
			},
			Spec: appsv1.ReplicaSetSpec{
				Replicas: &rep1,
				Template: corev1.PodTemplateSpec{
					ObjectMeta: metav1.ObjectMeta{Labels: map[string]string{"app": "api", "pod-template-hash": "hash1"}},
					Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "api", Image: "nginx:1.25"}}},
				},
			},
			Status: appsv1.ReplicaSetStatus{Replicas: 0, ReadyReplicas: 0},
		},
		&appsv1.ReplicaSet{
			ObjectMeta: metav1.ObjectMeta{
				Name:              "api-rs2",
				Namespace:         "default",
				CreationTimestamp: metav1.NewTime(time.Unix(1700000200, 0)),
				Annotations: map[string]string{
					"deployment.kubernetes.io/revision": "2",
					"kubernetes.io/change-cause":        "upgrade 1.27",
				},
				OwnerReferences: []metav1.OwnerReference{{
					Kind:       "Deployment",
					Name:       "api",
					UID:        "dep-uid-1",
					Controller: &isCtrl,
				}},
			},
			Spec: appsv1.ReplicaSetSpec{
				Replicas: &rep2,
				Template: corev1.PodTemplateSpec{
					ObjectMeta: metav1.ObjectMeta{Labels: map[string]string{"app": "api", "pod-template-hash": "hash2"}},
					Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "api", Image: "nginx:1.27"}}},
				},
			},
			Status: appsv1.ReplicaSetStatus{Replicas: 2, ReadyReplicas: 2},
		},
		&appsv1.StatefulSet{
			ObjectMeta: metav1.ObjectMeta{Name: "pg", Namespace: "default", UID: "sts-uid-1"},
			Spec: appsv1.StatefulSetSpec{
				Replicas: &rep2,
				Template: corev1.PodTemplateSpec{
					Spec: corev1.PodSpec{Containers: []corev1.Container{{Name: "db", Image: "postgres:16"}}},
				},
			},
			Status: appsv1.StatefulSetStatus{Replicas: 2, ReadyReplicas: 2, UpdateRevision: "pg-rev2"},
		},
		&appsv1.ControllerRevision{
			ObjectMeta: metav1.ObjectMeta{
				Name:              "pg-rev1",
				Namespace:         "default",
				CreationTimestamp: metav1.NewTime(time.Unix(1700000100, 0)),
				Annotations:       map[string]string{"kubernetes.io/change-cause": "pg 15"},
				OwnerReferences:   []metav1.OwnerReference{{Kind: "StatefulSet", Name: "pg", UID: "sts-uid-1", Controller: &isCtrl}},
			},
			Revision: 1,
			Data:     runtime.RawExtension{Raw: stsData1},
		},
		&appsv1.ControllerRevision{
			ObjectMeta: metav1.ObjectMeta{
				Name:              "pg-rev2",
				Namespace:         "default",
				CreationTimestamp: metav1.NewTime(time.Unix(1700000200, 0)),
				Annotations:       map[string]string{"kubernetes.io/change-cause": "pg 16"},
				OwnerReferences:   []metav1.OwnerReference{{Kind: "StatefulSet", Name: "pg", UID: "sts-uid-1", Controller: &isCtrl}},
			},
			Revision: 2,
			Data:     runtime.RawExtension{Raw: stsData2},
		},
		&appsv1.DaemonSet{
			ObjectMeta: metav1.ObjectMeta{Name: "agent", Namespace: "kube-system", UID: "ds-uid-1"},
			Spec: appsv1.DaemonSetSpec{
				Template: corev1.PodTemplateSpec{
					Spec: corev1.PodSpec{Containers: []corev1.Container{{Name: "agent", Image: "fluentbit:2.0"}}},
				},
			},
			Status: appsv1.DaemonSetStatus{DesiredNumberScheduled: 3, NumberReady: 3},
		},
		&appsv1.ControllerRevision{
			ObjectMeta: metav1.ObjectMeta{
				Name:            "agent-rev1",
				Namespace:       "kube-system",
				OwnerReferences: []metav1.OwnerReference{{Kind: "DaemonSet", Name: "agent", UID: "ds-uid-1", Controller: &isCtrl}},
			},
			Revision: 1,
			Data:     runtime.RawExtension{Raw: stsData1},
		},
		&appsv1.ControllerRevision{
			ObjectMeta: metav1.ObjectMeta{
				Name:            "agent-rev2",
				Namespace:       "kube-system",
				OwnerReferences: []metav1.OwnerReference{{Kind: "DaemonSet", Name: "agent", UID: "ds-uid-1", Controller: &isCtrl}},
			},
			Revision: 2,
			Data:     runtime.RawExtension{Raw: stsData2},
		},
	)
	cs.PrependReactor("create", "pods", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if action.GetSubresource() == "eviction" {
			if pdbBlocked.Load() {
				return true, nil, apierrors.NewTooManyRequests("PDB prevents eviction", 1)
			}
			return true, action.(k8stesting.CreateAction).GetObject(), nil
		}
		return false, nil, nil
	})

	mut := NewMutator(&fakeClusterProvider{clientset: cs})

	// 1. evict success + PDB 429 error
	evRes, err := mut.Execute(ctx, types.ActionRequest{
		ClusterID: "c1", Action: "evict", GVR: "v1/pods", Namespace: "default", Name: "web-pod",
	})
	if err != nil || !evRes.OK {
		t.Fatalf("evict failed: res=%+v err=%v", evRes, err)
	}
	pdbBlocked.Store(true)
	_, err = mut.Execute(ctx, types.ActionRequest{
		ClusterID: "c1", Action: "evict", GVR: "v1/pods", Namespace: "default", Name: "web-pod",
	})
	if err == nil || !apierrors.IsTooManyRequests(err) || !strings.Contains(err.Error(), "PodDisruptionBudget") {
		t.Fatalf("expected clear PDB 429 error, got %v", err)
	}

	// 2. cronjob_trigger, cronjob_suspend, cronjob_resume
	cjName := "very-long-cronjob-name-exceeding-normal-limits-for-testing-63char-cap"
	trigRes, err := mut.Execute(ctx, types.ActionRequest{
		ClusterID: "c1", Action: "cronjob_trigger", GVR: "batch/v1/cronjobs", Namespace: "default", Name: cjName,
	})
	if err != nil || !trigRes.OK || !strings.Contains(trigRes.Message, "-manual-") {
		t.Fatalf("cronjob_trigger failed: res=%+v err=%v", trigRes, err)
	}
	jobs, _ := cs.BatchV1().Jobs("default").List(ctx, metav1.ListOptions{})
	if len(jobs.Items) != 1 {
		t.Fatalf("expected 1 manual job created, got %d", len(jobs.Items))
	}
	job := jobs.Items[0]
	if len(job.Name) > 63 {
		t.Fatalf("expected manual job name <= 63 chars, got %d (%q)", len(job.Name), job.Name)
	}
	if job.Annotations["cronjob.kubernetes.io/instantiate"] != "manual" {
		t.Fatalf("missing manual instantiate annotation: %+v", job.Annotations)
	}
	if len(job.OwnerReferences) != 1 || job.OwnerReferences[0].Kind != "CronJob" || job.OwnerReferences[0].Name != cjName {
		t.Fatalf("unexpected job ownerReferences: %+v", job.OwnerReferences)
	}

	if _, err := mut.Execute(ctx, types.ActionRequest{
		ClusterID: "c1", Action: "cronjob_suspend", GVR: "batch/v1/cronjobs", Namespace: "default", Name: cjName,
	}); err != nil {
		t.Fatalf("cronjob_suspend failed: %v", err)
	}
	cjObj, _ := cs.BatchV1().CronJobs("default").Get(ctx, cjName, metav1.GetOptions{})
	if cjObj.Spec.Suspend == nil || !*cjObj.Spec.Suspend {
		t.Fatalf("expected CronJob suspended")
	}
	if _, err := mut.Execute(ctx, types.ActionRequest{
		ClusterID: "c1", Action: "cronjob_resume", GVR: "batch/v1/cronjobs", Namespace: "default", Name: cjName,
	}); err != nil {
		t.Fatalf("cronjob_resume failed: %v", err)
	}
	cjObj, _ = cs.BatchV1().CronJobs("default").Get(ctx, cjName, metav1.GetOptions{})
	if cjObj.Spec.Suspend == nil || *cjObj.Spec.Suspend {
		t.Fatalf("expected CronJob resumed")
	}

	// 3. rollout_pause / rollout_resume
	if _, err := mut.Execute(ctx, types.ActionRequest{
		ClusterID: "c1", Action: "rollout_pause", GVR: "apps/v1/deployments", Namespace: "default", Name: "api",
	}); err != nil {
		t.Fatalf("rollout_pause failed: %v", err)
	}
	depObj, _ := cs.AppsV1().Deployments("default").Get(ctx, "api", metav1.GetOptions{})
	if !depObj.Spec.Paused {
		t.Fatalf("expected Deployment paused")
	}
	if _, err := mut.Execute(ctx, types.ActionRequest{
		ClusterID: "c1", Action: "rollout_resume", GVR: "apps/v1/deployments", Namespace: "default", Name: "api",
	}); err != nil {
		t.Fatalf("rollout_resume failed: %v", err)
	}
	depObj, _ = cs.AppsV1().Deployments("default").Get(ctx, "api", metav1.GetOptions{})
	if depObj.Spec.Paused {
		t.Fatalf("expected Deployment resumed")
	}

	// 4. GetRolloutHistory (Deployment, StatefulSet, DaemonSet)
	depHist, err := mut.GetRolloutHistory(ctx, "c1", types.GVR{Group: "apps", Version: "v1", Resource: "deployments"}, "default", "api")
	if err != nil || len(depHist) != 2 {
		t.Fatalf("GetRolloutHistory Deployment: len=%d err=%v", len(depHist), err)
	}
	if depHist[0].Revision != 2 || !depHist[0].Current || depHist[1].Revision != 1 || depHist[1].Images[0] != "nginx:1.25" {
		t.Fatalf("unexpected Deployment history: %+v", depHist)
	}

	stsHist, err := mut.GetRolloutHistory(ctx, "c1", types.GVR{Group: "apps", Version: "v1", Resource: "statefulsets"}, "default", "pg")
	if err != nil || len(stsHist) != 2 || stsHist[0].Revision != 2 || !stsHist[0].Current {
		t.Fatalf("GetRolloutHistory StatefulSet: %+v err=%v", stsHist, err)
	}

	dsHist, err := mut.GetRolloutHistory(ctx, "c1", types.GVR{Group: "apps", Version: "v1", Resource: "daemonsets"}, "kube-system", "agent")
	if err != nil || len(dsHist) != 2 {
		t.Fatalf("GetRolloutHistory DaemonSet: %+v err=%v", dsHist, err)
	}

	// 5. rollout_undo (Deployment previous, StatefulSet explicit revision=1, DaemonSet previous)
	undoDep, err := mut.Execute(ctx, types.ActionRequest{
		ClusterID: "c1", Action: "rollout_undo", GVR: "apps/v1/deployments", Namespace: "default", Name: "api",
	})
	if err != nil || !undoDep.OK || !strings.Contains(undoDep.Message, "revision 1") {
		t.Fatalf("Deployment rollout_undo failed: res=%+v err=%v", undoDep, err)
	}
	depObj, _ = cs.AppsV1().Deployments("default").Get(ctx, "api", metav1.GetOptions{})
	if depObj.Spec.Template.Spec.Containers[0].Image != "nginx:1.25" {
		t.Fatalf("expected Deployment rolled back to nginx:1.25, got %s", depObj.Spec.Template.Spec.Containers[0].Image)
	}
	if _, hasHash := depObj.Spec.Template.Labels["pod-template-hash"]; hasHash {
		t.Fatalf("expected pod-template-hash stripped on rollback")
	}

	undoSts, err := mut.Execute(ctx, types.ActionRequest{
		ClusterID: "c1", Action: "rollout_undo", GVR: "apps/v1/statefulsets", Namespace: "default", Name: "pg", Revision: 1,
	})
	if err != nil || !undoSts.OK || !strings.Contains(undoSts.Message, "revision 1") {
		t.Fatalf("StatefulSet rollout_undo failed: res=%+v err=%v", undoSts, err)
	}
	stsObj, _ := cs.AppsV1().StatefulSets("default").Get(ctx, "pg", metav1.GetOptions{})
	if stsObj.Spec.Template.Spec.Containers[0].Image != "postgres:15" {
		t.Fatalf("expected StatefulSet rolled back to postgres:15, got %s", stsObj.Spec.Template.Spec.Containers[0].Image)
	}

	undoDs, err := mut.Execute(ctx, types.ActionRequest{
		ClusterID: "c1", Action: "rollout_undo", GVR: "apps/v1/daemonsets", Namespace: "kube-system", Name: "agent",
	})
	if err != nil || !undoDs.OK || !strings.Contains(undoDs.Message, "revision 1") {
		t.Fatalf("DaemonSet rollout_undo failed: res=%+v err=%v", undoDs, err)
	}
}

func TestApplierSecretSsaDiffRedactsAndRejectsRedactedPlaceholder(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/api":
			_ = json.NewEncoder(w).Encode(metav1.APIVersions{Versions: []string{"v1"}})
		case r.URL.Path == "/api/v1":
			_ = json.NewEncoder(w).Encode(metav1.APIResourceList{
				GroupVersion: "v1",
				APIResources: []metav1.APIResource{{Name: "secrets", Namespaced: true, Kind: "Secret"}},
			})
		case r.URL.Path == "/api/v1/namespaces/default/secrets/db-secret" && r.Method == http.MethodGet:
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "v1",
				"kind":       "Secret",
				"metadata": map[string]any{
					"name":      "db-secret",
					"namespace": "default",
					"annotations": map[string]any{
						"kubectl.kubernetes.io/last-applied-configuration": "old-secret-json",
						"keep": "yes",
					},
				},
				"data": map[string]any{"password": base64.StdEncoding.EncodeToString([]byte("old-secret-pw"))},
			})
		case r.URL.Path == "/api/v1/namespaces/default/secrets/db-secret" && r.Method == http.MethodPatch:
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "v1",
				"kind":       "Secret",
				"metadata": map[string]any{
					"name":      "db-secret",
					"namespace": "default",
					"annotations": map[string]any{
						"kubectl.kubernetes.io/last-applied-configuration": "new-secret-json",
						"keep": "yes",
					},
				},
				"data":       map[string]any{"password": base64.StdEncoding.EncodeToString([]byte("new-secret-pw"))},
				"stringData": map[string]any{"token": "plain-new-token"},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	cfg := &rest.Config{Host: srv.URL}
	cs, _ := kubernetes.NewForConfig(cfg)
	dyn, _ := dynamic.NewForConfig(cfg)
	applier := NewApplier(&fakeClusterProvider{restCfg: cfg, clientset: cs, dynClient: dyn})

	validSecretYAML := `apiVersion: v1
kind: Secret
metadata:
  name: db-secret
  namespace: default
stringData:
  token: plain-new-token
`
	diffRes, err := applier.SsaDiff(context.Background(), types.SsaDiffRequest{
		ClusterID: "c1",
		YAML:      validSecretYAML,
	})
	if err != nil {
		t.Fatalf("SsaDiff Secret: %v", err)
	}
	combined := diffRes.BeforeYAML + "\n" + diffRes.AfterYAML + "\n" + diffRes.UnifiedDiff
	for _, leak := range []string{"old-secret-pw", "new-secret-pw", "plain-new-token", "old-secret-json", "new-secret-json", base64.StdEncoding.EncodeToString([]byte("old-secret-pw"))} {
		if strings.Contains(combined, leak) {
			t.Fatalf("Secret SsaDiff leaked %q:\n%s", leak, combined)
		}
	}
	if !strings.Contains(diffRes.AfterYAML, "<REDACTED>") || !strings.Contains(diffRes.AfterYAML, `keep: "yes"`) {
		t.Fatalf("expected <REDACTED> and safe annotation preserved in AfterYAML:\n%s", diffRes.AfterYAML)
	}

	// Reject <REDACTED>, [REDACTED], and base64(<REDACTED>) in both SsaDiff and ApplyYAML
	b64Redacted := base64.StdEncoding.EncodeToString([]byte("<REDACTED>"))
	badManifests := []string{
		"apiVersion: v1\nkind: Secret\nmetadata:\n  name: db-secret\n  namespace: default\nstringData:\n  pw: \"<REDACTED>\"\n",
		"apiVersion: v1\nkind: Secret\nmetadata:\n  name: db-secret\n  namespace: default\nstringData:\n  pw: \"[REDACTED]\"\n",
		fmt.Sprintf("apiVersion: v1\nkind: Secret\nmetadata:\n  name: db-secret\n  namespace: default\ndata:\n  pw: %s\n", b64Redacted),
	}
	for _, bad := range badManifests {
		if _, err := applier.SsaDiff(context.Background(), types.SsaDiffRequest{ClusterID: "c1", YAML: bad}); err == nil || !strings.Contains(err.Error(), "invalid ") || !strings.Contains(err.Error(), "refusing to apply redacted Secret placeholder") {
			t.Fatalf("expected SsaDiff validation error for redacted Secret placeholder, got %v", err)
		}
		if _, err := applier.ApplyYAML(context.Background(), types.ApplyYamlRequest{ClusterID: "c1", YAML: bad}); err == nil || !strings.Contains(err.Error(), "invalid ") || !strings.Contains(err.Error(), "refusing to apply redacted Secret placeholder") {
			t.Fatalf("expected ApplyYAML validation error for redacted Secret placeholder, got %v", err)
		}
	}
}

func TestRolloutUndoJSONPatchRemovesNewerFieldsCronJobTrimAndDrainPreflight(t *testing.T) {
	ctx := context.Background()
	isCtrl := true
	rep1 := int32(1)

	// Deployment rev 2 added an annotation and env var that rev 1 did NOT have.
	cs := fake.NewSimpleClientset(
		&appsv1.Deployment{
			ObjectMeta: metav1.ObjectMeta{
				Name:        "web",
				Namespace:   "default",
				UID:         "dep-1",
				Annotations: map[string]string{"deployment.kubernetes.io/revision": "2"},
			},
			Spec: appsv1.DeploymentSpec{
				Replicas: &rep1,
				Template: corev1.PodTemplateSpec{
					ObjectMeta: metav1.ObjectMeta{
						Labels:      map[string]string{"app": "web"},
						Annotations: map[string]string{"extra-newer-key": "stale"},
					},
					Spec: corev1.PodSpec{
						NodeSelector: map[string]string{"disktype": "ssd"},
						Containers: []corev1.Container{{
							Name:  "web",
							Image: "nginx:1.27",
							Env:   []corev1.EnvVar{{Name: "NEW_FLAG", Value: "1"}},
						}},
					},
				},
			},
		},
		&appsv1.ReplicaSet{
			ObjectMeta: metav1.ObjectMeta{
				Name:            "web-rs1",
				Namespace:       "default",
				Annotations:     map[string]string{"deployment.kubernetes.io/revision": "1"},
				OwnerReferences: []metav1.OwnerReference{{Kind: "Deployment", Name: "web", UID: "dep-1", Controller: &isCtrl}},
			},
			Spec: appsv1.ReplicaSetSpec{
				Template: corev1.PodTemplateSpec{
					ObjectMeta: metav1.ObjectMeta{Labels: map[string]string{"app": "web", "pod-template-hash": "abc123"}},
					Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "web", Image: "nginx:1.25"}}},
				},
			},
		},
		&appsv1.ReplicaSet{
			ObjectMeta: metav1.ObjectMeta{
				Name:            "web-rs2",
				Namespace:       "default",
				Annotations:     map[string]string{"deployment.kubernetes.io/revision": "2"},
				OwnerReferences: []metav1.OwnerReference{{Kind: "Deployment", Name: "web", UID: "dep-1", Controller: &isCtrl}},
			},
			Spec: appsv1.ReplicaSetSpec{
				Template: corev1.PodTemplateSpec{
					ObjectMeta: metav1.ObjectMeta{Labels: map[string]string{"app": "web", "pod-template-hash": "def456"}},
					Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "web", Image: "nginx:1.27"}}},
				},
			},
		},
		// CronJob whose truncated prefix ends right on a '.' character
		&batchv1.CronJob{
			ObjectMeta: metav1.ObjectMeta{
				Name:      strings.Repeat("a", 46) + ".tail-exceeding-limit",
				Namespace: "default",
				UID:       "cj-dot",
			},
			Spec: batchv1.CronJobSpec{
				Schedule: "0 * * * *",
				JobTemplate: batchv1.JobTemplateSpec{
					Spec: batchv1.JobSpec{
						Template: corev1.PodTemplateSpec{
							Spec: corev1.PodSpec{RestartPolicy: corev1.RestartPolicyOnFailure, Containers: []corev1.Container{{Name: "j", Image: "busybox"}}},
						},
					},
				},
			},
		},
		// Node + DaemonSet pod for Drain pre-flight check (must NOT cordon node on blocker)
		&corev1.Node{ObjectMeta: metav1.ObjectMeta{Name: "preflight-node"}},
		&corev1.Pod{
			ObjectMeta: metav1.ObjectMeta{
				Name:      "ds-blocker",
				Namespace: "kube-system",
				OwnerReferences: []metav1.OwnerReference{{Kind: "DaemonSet", Name: "ds", Controller: &isCtrl}},
			},
			Spec:   corev1.PodSpec{NodeName: "preflight-node"},
			Status: corev1.PodStatus{Phase: corev1.PodRunning},
		},
		&corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "pdb-pod", Namespace: "default"}},
	)
	cs.PrependReactor("create", "pods", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if action.GetSubresource() == "eviction" {
			return true, nil, apierrors.NewTooManyRequests("pdb blocked", 1)
		}
		return false, nil, nil
	})

	mut := NewMutator(&fakeClusterProvider{clientset: cs})

	// 1. JSONPatchType RolloutUndo removes newer annotation, nodeSelector, and env
	if _, err := mut.Execute(ctx, types.ActionRequest{
		ClusterID: "c1", Action: "rollout_undo", GVR: "apps/v1/deployments", Namespace: "default", Name: "web",
	}); err != nil {
		t.Fatalf("RolloutUndo failed: %v", err)
	}
	dep, _ := cs.AppsV1().Deployments("default").Get(ctx, "web", metav1.GetOptions{})
	if _, hasAnn := dep.Spec.Template.Annotations["extra-newer-key"]; hasAnn {
		t.Fatalf("expected extra-newer-key removed by JSONPatchType rollback, got %+v", dep.Spec.Template.Annotations)
	}
	if len(dep.Spec.Template.Spec.NodeSelector) != 0 || len(dep.Spec.Template.Spec.Containers[0].Env) != 0 {
		t.Fatalf("expected newer nodeSelector/env removed, got spec=%+v", dep.Spec.Template.Spec)
	}

	// 2. TriggerCronJob trims trailing '.' and generates unique names
	if _, err := mut.Execute(ctx, types.ActionRequest{
		ClusterID: "c1", Action: "cronjob_trigger", GVR: "batch/v1/cronjobs", Namespace: "default", Name: strings.Repeat("a", 46) + ".tail-exceeding-limit",
	}); err != nil {
		t.Fatalf("TriggerCronJob 1: %v", err)
	}
	if _, err := mut.Execute(ctx, types.ActionRequest{
		ClusterID: "c1", Action: "cronjob_trigger", GVR: "batch/v1/cronjobs", Namespace: "default", Name: strings.Repeat("a", 46) + ".tail-exceeding-limit",
	}); err != nil {
		t.Fatalf("TriggerCronJob 2: %v", err)
	}
	jobs, _ := cs.BatchV1().Jobs("default").List(ctx, metav1.ListOptions{})
	if len(jobs.Items) != 2 || jobs.Items[0].Name == jobs.Items[1].Name {
		t.Fatalf("expected 2 unique manual jobs, got %+v", jobs.Items)
	}
	for _, j := range jobs.Items {
		if strings.Contains(j.Name, ".-manual-") || len(j.Name) > 63 {
			t.Fatalf("invalid CronJob manual job name %q", j.Name)
		}
	}

	// 3. Drain pre-flight blocker leaves node uncordoned
	if _, err := mut.Drain(ctx, types.ActionRequest{ClusterID: "c1", Name: "preflight-node"}); err == nil {
		t.Fatalf("expected Drain to fail pre-flight")
	}
	nodeObj, _ := cs.CoreV1().Nodes().Get(ctx, "preflight-node", metav1.GetOptions{})
	if nodeObj.Spec.Unschedulable {
		t.Fatalf("expected node to remain schedulable when Drain fails pre-flight")
	}

	// 4. EvictPod wraps 429 with ErrPDBBlocked
	_, evErr := mut.EvictPod(ctx, types.ActionRequest{ClusterID: "c1", GVR: "v1/pods", Namespace: "default", Name: "pdb-pod"})
	if !errors.Is(evErr, ErrPDBBlocked) {
		t.Fatalf("expected ErrPDBBlocked, got %v", evErr)
	}
}

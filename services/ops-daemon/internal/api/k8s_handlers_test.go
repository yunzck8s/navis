package api

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/validation/field"
	"k8s.io/client-go/dynamic"
	dynfake "k8s.io/client-go/dynamic/fake"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/rest"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/gateway"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/actions"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/cluster"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/helm"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/kubeconfig"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/watch"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/mcp"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/policy"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/scheduler"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

func TestWriteK8sErrMappingsAndEnvelope(t *testing.T) {
	gr := schema.GroupResource{Group: "apps", Resource: "deployments"}
	gk := schema.GroupKind{Group: "apps", Kind: "Deployment"}

	tests := []struct {
		name           string
		err            error
		wantStatus     int
		wantCode       string
		wantRetryable  bool
		wantReason     string
		wantDetails    []string
	}{
		{
			name:          "forbidden 403",
			err:           fmt.Errorf("wrapped: %w", apierrors.NewForbidden(gr, "web", errors.New("cannot patch deployments"))),
			wantStatus:    http.StatusForbidden,
			wantCode:      "FORBIDDEN",
			wantRetryable: false,
			wantReason:    string(metav1.StatusReasonForbidden),
		},
		{
			name:          "unauthorized 401",
			err:           apierrors.NewUnauthorized("token expired"),
			wantStatus:    http.StatusUnauthorized,
			wantCode:      "UNAUTHORIZED",
			wantRetryable: false,
			wantReason:    string(metav1.StatusReasonUnauthorized),
		},
		{
			name:          "k8s not found 404",
			err:           apierrors.NewNotFound(gr, "missing"),
			wantStatus:    http.StatusNotFound,
			wantCode:      "NOT_FOUND",
			wantRetryable: false,
			wantReason:    string(metav1.StatusReasonNotFound),
		},
		{
			name:          "store not found 404",
			err:           fmt.Errorf("cluster lookup: %w", store.ErrNotFound),
			wantStatus:    http.StatusNotFound,
			wantCode:      "NOT_FOUND",
			wantRetryable: false,
		},
		{
			name:          "conflict 409",
			err:           apierrors.NewConflict(gr, "web", errors.New("resourceVersion mismatch")),
			wantStatus:    http.StatusConflict,
			wantCode:      "CONFLICT",
			wantRetryable: true,
			wantReason:    string(metav1.StatusReasonConflict),
		},
		{
			name:          "already exists 409",
			err:           apierrors.NewAlreadyExists(gr, "web"),
			wantStatus:    http.StatusConflict,
			wantCode:      "ALREADY_EXISTS",
			wantRetryable: false,
			wantReason:    string(metav1.StatusReasonAlreadyExists),
		},
		{
			name: "invalid 422 with field causes",
			err: apierrors.NewInvalid(gk, "web", field.ErrorList{
				field.Invalid(field.NewPath("spec", "replicas"), -1, "must be non-negative"),
				field.Required(field.NewPath("spec", "selector"), "selector is required"),
			}),
			wantStatus:    http.StatusUnprocessableEntity,
			wantCode:      "INVALID",
			wantRetryable: false,
			wantReason:    string(metav1.StatusReasonInvalid),
			wantDetails: []string{
				"spec.replicas: Invalid value: -1: must be non-negative",
				"spec.selector: Required value: selector is required",
			},
		},
		{
			name:          "bad request 400",
			err:           apierrors.NewBadRequest("malformed patch"),
			wantStatus:    http.StatusBadRequest,
			wantCode:      "INVALID",
			wantRetryable: false,
			wantReason:    string(metav1.StatusReasonBadRequest),
		},
		{
			name:          "too many requests 429",
			err:           apierrors.NewTooManyRequests("apiserver busy", 5),
			wantStatus:    http.StatusTooManyRequests,
			wantCode:      "RATE_LIMITED",
			wantRetryable: true,
			wantReason:    string(metav1.StatusReasonTooManyRequests),
		},
		{
			name:          "pdb blocked 429",
			err:           fmt.Errorf("%w: pod default/web (429 TooManyRequests): %w", actions.ErrPDBBlocked, apierrors.NewTooManyRequests("pdb blocked", 1)),
			wantStatus:    http.StatusTooManyRequests,
			wantCode:      "PDB_BLOCKED",
			wantRetryable: true,
			wantReason:    string(metav1.StatusReasonTooManyRequests),
		},
		{
			name:          "server timeout 504",
			err:           apierrors.NewServerTimeout(gr, "list", 2),
			wantStatus:    http.StatusGatewayTimeout,
			wantCode:      "TIMEOUT",
			wantRetryable: true,
			wantReason:    string(metav1.StatusReasonServerTimeout),
		},
		{
			name:          "timeout 504",
			err:           apierrors.NewTimeoutError("request timed out", 3),
			wantStatus:    http.StatusGatewayTimeout,
			wantCode:      "TIMEOUT",
			wantRetryable: true,
			wantReason:    string(metav1.StatusReasonTimeout),
		},
		{
			name:          "context deadline exceeded 504",
			err:           fmt.Errorf("helm install: %w", context.DeadlineExceeded),
			wantStatus:    http.StatusGatewayTimeout,
			wantCode:      "TIMEOUT",
			wantRetryable: true,
		},
		{
			name:          "cluster offline 503",
			err:           errors.New(`cluster "prod-east" is offline: dial tcp 10.0.0.1:6443: i/o timeout`),
			wantStatus:    http.StatusServiceUnavailable,
			wantCode:      "CLUSTER_OFFLINE",
			wantRetryable: true,
		},
		{
			name:          "cluster not connected 503",
			err:           errors.New("cluster client is not connected"),
			wantStatus:    http.StatusServiceUnavailable,
			wantCode:      "CLUSTER_OFFLINE",
			wantRetryable: true,
		},
		{
			name:          "validation text required 400",
			err:           errors.New("namespace is required"),
			wantStatus:    http.StatusBadRequest,
			wantCode:      "INVALID",
			wantRetryable: false,
		},
		{
			name:          "validation text invalid 400",
			err:           errors.New("invalid gvr format"),
			wantStatus:    http.StatusBadRequest,
			wantCode:      "INVALID",
			wantRetryable: false,
		},
		{
			name:          "validation text must be 400",
			err:           errors.New("gracePeriodSeconds must be >= 0"),
			wantStatus:    http.StatusBadRequest,
			wantCode:      "INVALID",
			wantRetryable: false,
		},
		{
			name:          "internal fallback 500",
			err:           errors.New("unexpected nil pointer in decoder"),
			wantStatus:    http.StatusInternalServerError,
			wantCode:      "INTERNAL",
			wantRetryable: false,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			writeK8sErr(rec, tc.err)

			if rec.Code != tc.wantStatus {
				t.Fatalf("status = %d, want %d (body=%s)", rec.Code, tc.wantStatus, rec.Body.String())
			}

			var got map[string]any
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatalf("unmarshal response: %v", err)
			}

			if got["error"] != tc.err.Error() {
				t.Errorf("error = %v, want %q", got["error"], tc.err.Error())
			}
			if got["code"] != tc.wantCode {
				t.Errorf("code = %v, want %q", got["code"], tc.wantCode)
			}
			if int(got["httpStatus"].(float64)) != tc.wantStatus {
				t.Errorf("httpStatus = %v, want %d", got["httpStatus"], tc.wantStatus)
			}
			if got["retryable"] != tc.wantRetryable {
				t.Errorf("retryable = %v, want %v", got["retryable"], tc.wantRetryable)
			}

			gotReason, _ := got["k8sReason"].(string)
			if gotReason != tc.wantReason {
				t.Errorf("k8sReason = %q, want %q", gotReason, tc.wantReason)
			}

			var gotDetails []string
			if rawDetails, ok := got["details"].([]any); ok {
				for _, item := range rawDetails {
					if s, ok := item.(string); ok {
						gotDetails = append(gotDetails, s)
					}
				}
			}
			if !reflect.DeepEqual(gotDetails, tc.wantDetails) {
				t.Errorf("details = %#v, want %#v", gotDetails, tc.wantDetails)
			}
		})
	}
}

func TestWriteK8sErrNilNoOp(t *testing.T) {
	rec := httptest.NewRecorder()
	writeK8sErr(rec, nil)
	if rec.Body.Len() != 0 {
		t.Fatalf("expected empty body for nil err, got %q", rec.Body.String())
	}
}

type handlerFakeClusterProvider struct {
	restCfg   *rest.Config
	clientset kubernetes.Interface
	dynClient dynamic.Interface
}

func (f *handlerFakeClusterProvider) GetClusterConfig(_ context.Context, _ string) (*rest.Config, kubernetes.Interface, dynamic.Interface, error) {
	return f.restCfg, f.clientset, f.dynClient, nil
}
func (f *handlerFakeClusterProvider) GetClusterSummary(id string) (types.ClusterSummary, bool) {
	return types.ClusterSummary{ID: id, Name: "test", Status: types.ClusterStatusAccessGranted}, true
}
func (f *handlerFakeClusterProvider) ListClusterSummaries() []types.ClusterSummary { return nil }
func (f *handlerFakeClusterProvider) MarkClusterUsed(_ string) func()             { return func() {} }
func (f *handlerFakeClusterProvider) GetClusterPrefs(_ string) (store.K8sCluster, bool) {
	return store.K8sCluster{}, false
}

func TestSecretRedactionSelectorsAndRolloutHistoryRoute(t *testing.T) {
	var gotFieldSel, gotLabelSel string
	k8sSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/namespaces/default/secrets/db-secret":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "v1",
				"kind":       "Secret",
				"metadata":   map[string]any{"name": "db-secret", "namespace": "default", "uid": "sec-1"},
				"type":       "Opaque",
				"data": map[string]any{
					"password": base64.StdEncoding.EncodeToString([]byte("supersecret")),
				},
				"stringData": map[string]any{
					"note": "plain",
				},
			})
		case "/api/v1/namespaces/default/pods":
			gotFieldSel = r.URL.Query().Get("fieldSelector")
			gotLabelSel = r.URL.Query().Get("labelSelector")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "v1",
				"kind":       "PodList",
				"metadata":   map[string]any{"resourceVersion": "1"},
				"items":      []any{},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer k8sSrv.Close()

	cfg := &rest.Config{Host: k8sSrv.URL}
	dyn, _ := dynamic.NewForConfig(cfg)
	isCtrl := true
	cs := fake.NewSimpleClientset(
		&appsv1.Deployment{
			ObjectMeta: metav1.ObjectMeta{
				Name:        "api",
				Namespace:   "default",
				UID:         "dep-1",
				Annotations: map[string]string{"deployment.kubernetes.io/revision": "1"},
			},
		},
		&appsv1.ReplicaSet{
			ObjectMeta: metav1.ObjectMeta{
				Name:              "api-rs1",
				Namespace:         "default",
				CreationTimestamp: metav1.NewTime(time.Unix(1700000100, 0)),
				Annotations:       map[string]string{"deployment.kubernetes.io/revision": "1"},
				OwnerReferences:   []metav1.OwnerReference{{Kind: "Deployment", Name: "api", UID: "dep-1", Controller: &isCtrl}},
			},
			Spec: appsv1.ReplicaSetSpec{
				Template: corev1.PodTemplateSpec{
					Spec: corev1.PodSpec{Containers: []corev1.Container{{Name: "api", Image: "nginx:1.25"}}},
				},
			},
		},
	)
	cp := &handlerFakeClusterProvider{restCfg: cfg, clientset: cs, dynClient: dyn}
	mux := watch.NewMultiplexer(cp, nil, watch.Options{})
	defer mux.Close()
	mut := actions.NewMutator(cp)

	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer st.Close()
	bus := eventbus.New()
	gw, _ := gateway.New(context.Background(), st, bus)
	gate := policy.NewApprovalGate(st, bus, time.Minute)
	mcpSrv := mcp.New("test", "tok", t.TempDir(), st, gate)
	sched := scheduler.New(st, bus, time.Second)
	srv := New("tok", st, bus, gw, gate, mcpSrv, sched, WithK8s(K8sDeps{
		Multiplexer: mux,
		Mutator:     mut,
	}))

	ctrlSrv := httptest.NewServer(srv.ControlHandler())
	defer ctrlSrv.Close()
	gwSrv := httptest.NewServer(srv.GatewayHandler())
	defer gwSrv.Close()

	doPost := func(base, path string, body any) *http.Response {
		b, _ := json.Marshal(body)
		req, _ := http.NewRequest(http.MethodPost, base+path, bytes.NewReader(b))
		req.Header.Set("Authorization", "Bearer tok")
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("POST %s%s: %v", base, path, err)
		}
		return resp
	}

	// 1. Secret redaction by default (revealSecrets=false)
	resp := doPost(ctrlSrv.URL, "/api/k8s/clusters/c1/resources/get", map[string]any{
		"gvr":       "v1/secrets",
		"namespace": "default",
		"name":      "db-secret",
	})
	defer resp.Body.Close()
	var getOut struct {
		Item types.CompactItem `json:"item"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&getOut)
	if getOut.Item.Summary["secretRedacted"] != true {
		t.Fatalf("expected secretRedacted=true, got %+v", getOut.Item.Summary)
	}
	sizes, _ := getOut.Item.Summary["secretDataSizes"].(map[string]any)
	if int(sizes["password"].(float64)) != len("supersecret") || int(sizes["note"].(float64)) != len("plain") {
		t.Fatalf("unexpected secretDataSizes: %+v", sizes)
	}
	var rawObj map[string]any
	_ = json.Unmarshal(getOut.Item.Raw, &rawObj)
	if rawObj["data"].(map[string]any)["password"] != "<REDACTED>" || rawObj["stringData"].(map[string]any)["note"] != "<REDACTED>" {
		t.Fatalf("expected redacted raw secret values, got %+v", rawObj)
	}

	// 2. revealSecrets=true returns raw values
	respRev := doPost(ctrlSrv.URL, "/api/k8s/clusters/c1/resources/get", map[string]any{
		"gvr":           "v1/secrets",
		"namespace":     "default",
		"name":          "db-secret",
		"revealSecrets": true,
	})
	defer respRev.Body.Close()
	var getRev struct {
		Item types.CompactItem `json:"item"`
	}
	_ = json.NewDecoder(respRev.Body).Decode(&getRev)
	if getRev.Item.Summary["secretRedacted"] != false {
		t.Fatalf("expected secretRedacted=false, got %+v", getRev.Item.Summary)
	}
	var rawRev map[string]any
	_ = json.Unmarshal(getRev.Item.Raw, &rawRev)
	wantB64 := base64.StdEncoding.EncodeToString([]byte("supersecret"))
	if rawRev["data"].(map[string]any)["password"] != wantB64 {
		t.Fatalf("expected unredacted secret password %q, got %v", wantB64, rawRev["data"])
	}

	// 3. ListResources forwards fieldSelector and labelSelector
	respList := doPost(ctrlSrv.URL, "/api/k8s/clusters/c1/resources/list", map[string]any{
		"gvr":           "v1/pods",
		"namespaces":    []string{"default"},
		"fieldSelector": "status.phase=Running",
		"labelSelector": "app=api",
	})
	_ = respList.Body.Close()
	if gotFieldSel != "status.phase=Running" || gotLabelSel != "app=api" {
		t.Fatalf("expected selectors forwarded, got field=%q label=%q", gotFieldSel, gotLabelSel)
	}

	// 4. Rollout history on controlMux succeeds, on gatewayMux returns 404
	respHist := doPost(ctrlSrv.URL, "/api/k8s/clusters/c1/rollout-history", map[string]any{
		"gvr":       "apps/v1/deployments",
		"namespace": "default",
		"name":      "api",
	})
	defer respHist.Body.Close()
	if respHist.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on controlMux rollout-history, got %d", respHist.StatusCode)
	}
	var histOut struct {
		Revisions []types.RolloutRevision `json:"revisions"`
	}
	_ = json.NewDecoder(respHist.Body).Decode(&histOut)
	if len(histOut.Revisions) != 1 || histOut.Revisions[0].Revision != 1 {
		t.Fatalf("unexpected rollout history response: %+v", histOut)
	}

	respGw := doPost(gwSrv.URL, "/api/k8s/clusters/c1/rollout-history", map[string]any{
		"gvr":       "apps/v1/deployments",
		"namespace": "default",
		"name":      "api",
	})
	_ = respGw.Body.Close()
	if respGw.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 on gatewayMux for rollout-history, got %d", respGw.StatusCode)
	}
}

func TestUnifiedK8sUIAuditAndMCPAuditFiltering(t *testing.T) {
	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer st.Close()
	bus := eventbus.New()
	gw, _ := gateway.New(context.Background(), st, bus)
	gate := policy.NewApprovalGate(st, bus, time.Minute)
	mcpSrv := mcp.New("test", "tok", t.TempDir(), st, gate)
	sched := scheduler.New(st, bus, time.Second)

	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: "web-1", Namespace: "default"},
	}
	cs := fake.NewSimpleClientset(pod)
	scheme := runtime.NewScheme()
	_ = corev1.AddToScheme(scheme)
	dyn := dynfake.NewSimpleDynamicClient(scheme, pod)
	cp := &handlerFakeClusterProvider{restCfg: &rest.Config{Host: "http://127.0.0.1:0"}, clientset: cs, dynClient: dyn}
	mut := actions.NewMutator(cp)
	srv := New("tok", st, bus, gw, gate, mcpSrv, sched, WithK8s(K8sDeps{
		Mutator: mut,
	}))

	ctrlSrv := httptest.NewServer(srv.ControlHandler())
	defer ctrlSrv.Close()
	gwSrv := httptest.NewServer(srv.GatewayHandler())
	defer gwSrv.Close()

	// Seed one MCP K8s audit log, one non-K8s MCP audit log, and one MCP K8s log on another cluster
	ctx := context.Background()
	if _, err := st.InsertAuditLog(ctx, store.AuditLog{
		SessionID:     "sess-mcp-1",
		Actor:         "mcp-agent",
		Action:        "mcp.tool.call",
		ToolName:      "k8s_scale",
		RiskLevel:     "mutating",
		Decision:      "allow",
		InputSummary:  `{"clusterId":"c1","name":"api"}`,
		OutputSummary: "scaled to 3",
		DurationMs:    42,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InsertAuditLog(ctx, store.AuditLog{
		SessionID:     "sess-mcp-2",
		Actor:         "mcp-agent",
		Action:        "mcp.tool.call",
		ToolName:      "read_file",
		RiskLevel:     "read_only",
		Decision:      "auto_allow",
		InputSummary:  `{"path":"/etc/hosts"}`,
		OutputSummary: "ok",
		DurationMs:    2,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := st.InsertAuditLog(ctx, store.AuditLog{
		SessionID:     "sess-mcp-3",
		Actor:         "mcp-agent",
		Action:        "mcp.tool.call",
		ToolName:      "k8s_get_resource",
		RiskLevel:     "read_only",
		Decision:      "auto_allow",
		InputSummary:  `{"clusterId":"c2","name":"other"}`,
		OutputSummary: "ok",
		DurationMs:    8,
	}); err != nil {
		t.Fatal(err)
	}

	// Trigger a UI action (delete pod on cluster c1) via POST /api/k8s/clusters/c1/actions
	body, _ := json.Marshal(types.ActionRequest{
		Action:    "delete",
		GVR:       "v1/pods",
		Namespace: "default",
		Name:      "web-1",
	})
	req, _ := http.NewRequest(http.MethodPost, ctrlSrv.URL+"/api/k8s/clusters/c1/actions", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer tok")
	req.Header.Set("Content-Type", "application/json")
	actResp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST action: %v", err)
	}
	_ = actResp.Body.Close()
	if actResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 for UI delete action, got %d", actResp.StatusCode)
	}

	// Query GET /api/k8s/audit?clusterId=c1 on controlMux
	auditReq, _ := http.NewRequest(http.MethodGet, ctrlSrv.URL+"/api/k8s/audit?clusterId=c1&limit=50", nil)
	auditReq.Header.Set("Authorization", "Bearer tok")
	auditResp, err := http.DefaultClient.Do(auditReq)
	if err != nil {
		t.Fatalf("GET audit: %v", err)
	}
	defer auditResp.Body.Close()
	if auditResp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200 on /api/k8s/audit, got %d", auditResp.StatusCode)
	}
	var out struct {
		Entries []types.K8sAuditEntry `json:"entries"`
	}
	if err := json.NewDecoder(auditResp.Body).Decode(&out); err != nil {
		t.Fatal(err)
	}
	if len(out.Entries) != 2 {
		t.Fatalf("expected 2 entries for cluster c1 (1 UI + 1 MCP, excluding read_file and c2), got %+v", out.Entries)
	}
	if out.Entries[0].Actor != "ui" || out.Entries[0].ToolName != "k8s_ui_delete" || out.Entries[0].RiskTier != "destructive" || out.Entries[0].Decision != "ui_confirmed" {
		t.Fatalf("unexpected UI audit entry: %+v", out.Entries[0])
	}
	if out.Entries[1].Actor != "mcp" || out.Entries[1].ToolName != "k8s_scale" || out.Entries[1].ClusterID != "c1" {
		t.Fatalf("unexpected MCP audit entry: %+v", out.Entries[1])
	}

	// Verify /api/k8s/audit is NOT exposed on gatewayMux
	gwAuditReq, _ := http.NewRequest(http.MethodGet, gwSrv.URL+"/api/k8s/audit", nil)
	gwAuditReq.Header.Set("Authorization", "Bearer tok")
	gwAuditResp, _ := http.DefaultClient.Do(gwAuditReq)
	_ = gwAuditResp.Body.Close()
	if gwAuditResp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 on gatewayMux /api/k8s/audit, got %d", gwAuditResp.StatusCode)
	}
}

func TestSecretLastAppliedStrippedRedactedApplyHTTP400AndFullUIAuditCoverage(t *testing.T) {
	ctx := context.Background()
	tmp := t.TempDir()
	st, err := store.Open(filepath.Join(tmp, "ops.db"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	defer st.Close()
	bus := eventbus.New()
	gw, _ := gateway.New(ctx, st, bus)
	gate := policy.NewApprovalGate(st, bus, time.Minute)
	mcpSrv := mcp.New("test", "tok", tmp, st, gate)
	sched := scheduler.New(st, bus, time.Second)

	k8sSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/api/v1/namespaces/default/secrets/db-secret" {
			_ = json.NewEncoder(w).Encode(map[string]any{
				"apiVersion": "v1",
				"kind":       "Secret",
				"metadata": map[string]any{
					"name":      "db-secret",
					"namespace": "default",
					"uid":       "sec-1",
					"annotations": map[string]any{
						"kubectl.kubernetes.io/last-applied-configuration": `{"data":{"password":"c3VwZXJzZWNyZXQ="}}`,
						"kubernetes.io/token-secret.name":                  "tok-sec",
						"keep": "true",
					},
				},
				"data": map[string]any{"password": base64.StdEncoding.EncodeToString([]byte("supersecret"))},
			})
			return
		}
		http.NotFound(w, r)
	}))
	defer k8sSrv.Close()

	cfg := &rest.Config{Host: k8sSrv.URL}
	cs := fake.NewSimpleClientset()
	dyn, _ := dynamic.NewForConfig(cfg)
	cp := &handlerFakeClusterProvider{restCfg: cfg, clientset: cs, dynClient: dyn}
	mux := watch.NewMultiplexer(cp, nil, watch.Options{})
	defer mux.Close()

	homeDir := filepath.Join(tmp, "home")
	_ = os.MkdirAll(homeDir, 0o755)
	kc := kubeconfig.NewManager(st, bus, kubeconfig.Options{HomeDir: homeDir, DisableEnvDiscovery: true})
	defer kc.Close()
	clMgr := cluster.NewManager(st, kc, bus, cluster.Options{})
	defer clMgr.Close()

	helmClient := helm.NewClient(clMgr)
	repoSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/x-yaml")
		_, _ = w.Write([]byte("apiVersion: v1\nentries: {}\ngenerated: \"2026-01-01T00:00:00Z\"\n"))
	}))
	defer repoSrv.Close()

	// Point HOME / XDG dirs into tmp via kubeconfig import + cluster prefs
	t.Setenv("HELM_REPOSITORY_CONFIG", filepath.Join(tmp, "helm-repos.yaml"))
	t.Setenv("HELM_REPOSITORY_CACHE", filepath.Join(tmp, "helm-cache"))
	helmClient = helm.NewClient(clMgr)

	srv := New("tok", st, bus, gw, gate, mcpSrv, sched, WithK8s(K8sDeps{
		Kubeconfig:  kc,
		Clusters:    clMgr,
		Multiplexer: mux,
		Applier:     actions.NewApplier(cp),
		Helm:        helmClient,
	}))
	ctrlSrv := httptest.NewServer(srv.ControlHandler())
	defer ctrlSrv.Close()

	doReq := func(method, path string, body any) *http.Response {
		var rBody *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			rBody = bytes.NewReader(b)
		} else {
			rBody = bytes.NewReader(nil)
		}
		req, _ := http.NewRequest(method, ctrlSrv.URL+path, rBody)
		req.Header.Set("Authorization", "Bearer tok")
		req.Header.Set("Content-Type", "application/json")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatalf("%s %s: %v", method, path, err)
		}
		return resp
	}

	// 1. Secret get strips last-applied-configuration & token-secret from item.Annotations AND item.Raw
	getResp := doReq(http.MethodPost, "/api/k8s/clusters/c1/resources/get", map[string]any{
		"gvr": "v1/secrets", "namespace": "default", "name": "db-secret",
	})
	var getOut struct {
		Item types.CompactItem `json:"item"`
	}
	_ = json.NewDecoder(getResp.Body).Decode(&getOut)
	_ = getResp.Body.Close()
	if _, ok := getOut.Item.Annotations["kubectl.kubernetes.io/last-applied-configuration"]; ok {
		t.Fatalf("expected last-applied-configuration stripped from item.Annotations: %+v", getOut.Item.Annotations)
	}
	if _, ok := getOut.Item.Annotations["kubernetes.io/token-secret.name"]; ok {
		t.Fatalf("expected token-secret stripped from item.Annotations: %+v", getOut.Item.Annotations)
	}
	if strings.Contains(string(getOut.Item.Raw), "last-applied-configuration") || strings.Contains(string(getOut.Item.Raw), "supersecret") {
		t.Fatalf("expected last-applied-configuration and plaintext secret stripped from Raw: %s", string(getOut.Item.Raw))
	}

	// 2. Redacted Secret rejected with HTTP 400 INVALID on ApplyYAML & SsaDiff
	redactedSecretYAML := "apiVersion: v1\nkind: Secret\nmetadata:\n  name: db-secret\n  namespace: default\nstringData:\n  password: \"<REDACTED>\"\n"
	for _, ep := range []string{"/api/k8s/clusters/c1/apply", "/api/k8s/clusters/c1/ssa-diff"} {
		resp := doReq(http.MethodPost, ep, map[string]any{"yaml": redactedSecretYAML})
		_ = resp.Body.Close()
		if resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("expected 400 for redacted Secret on %s, got %d", ep, resp.StatusCode)
		}
	}

	// 3. UI Audit coverage across kubeconfig, cluster prefs, and helm repo handlers
	srcFile := filepath.Join(tmp, "extra.kubeconfig")
	kubeYAML := fmt.Sprintf("apiVersion: v1\nkind: Config\nclusters:\n- name: c\n  cluster:\n    server: %s\nusers:\n- name: u\n  user:\n    token: t\ncontexts:\n- name: ctx1\n  context:\n    cluster: c\n    user: u\ncurrent-context: ctx1\n", k8sSrv.URL)
	_ = os.WriteFile(srcFile, []byte(kubeYAML), 0o600)

	addSrcResp := doReq(http.MethodPost, "/api/k8s/sources", map[string]any{"kind": "file", "path": srcFile})
	var addedSrc types.KubeconfigSource
	_ = json.NewDecoder(addSrcResp.Body).Decode(&addedSrc)
	_ = addSrcResp.Body.Close()

	impResp := doReq(http.MethodPost, "/api/k8s/sources/import", map[string]any{"name": "imp1", "yaml": kubeYAML})
	_ = impResp.Body.Close()

	_ = clMgr.Start(ctx)
	clusters := clMgr.ListClusterSummaries()
	if len(clusters) > 0 {
		prefsResp := doReq(http.MethodPut, "/api/k8s/clusters/"+clusters[0].ID+"/prefs", map[string]any{"alias": "prod"})
		_ = prefsResp.Body.Close()
	}

	if addedSrc.ID != "" {
		delSrcResp := doReq(http.MethodDelete, "/api/k8s/sources/"+addedSrc.ID, nil)
		_ = delSrcResp.Body.Close()
	}

	addRepoResp := doReq(http.MethodPost, "/api/k8s/helm/repos", map[string]any{"name": "testrepo", "url": repoSrv.URL})
	_ = addRepoResp.Body.Close()
	updRepoResp := doReq(http.MethodPost, "/api/k8s/helm/repos/update", nil)
	_ = updRepoResp.Body.Close()
	delRepoResp := doReq(http.MethodDelete, "/api/k8s/helm/repos/testrepo", nil)
	_ = delRepoResp.Body.Close()

	logs, err := st.ListAuditLogs(ctx, "", 200)
	if err != nil {
		t.Fatal(err)
	}
	seenTools := map[string]bool{}
	for _, l := range logs {
		seenTools[l.ToolName] = true
	}
	for _, want := range []string{
		"k8s_ui_add_source",
		"k8s_ui_import_source",
		"k8s_ui_update_cluster_prefs",
		"k8s_ui_delete_source",
		"k8s_ui_helm_add_repo",
		"k8s_ui_helm_update_repos",
		"k8s_ui_helm_remove_repo",
	} {
		if !seenTools[want] {
			t.Fatalf("missing UI audit log for %s; got tools=%+v", want, seenTools)
		}
	}
}

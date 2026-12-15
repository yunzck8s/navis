package api

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/actions"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/cluster"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/helm"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/kubeconfig"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/metrics"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/stream"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/watch"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

// K8sDeps bundles all Kubernetes engine components exposed on the host-only controlMux.
type K8sDeps struct {
	Kubeconfig   *kubeconfig.Manager
	Clusters     *cluster.Manager
	CRDs         *watch.CRDRegistry
	Multiplexer  *watch.Multiplexer
	Logs         *stream.LogStreamer
	Exec         *stream.ExecManager
	PortForwards *stream.PortForwardManager
	WSHub        *stream.WSHub
	Mutator      *actions.Mutator
	Applier      *actions.Applier
	Helm         *helm.Client
	Metrics      *metrics.Provider
}

func (s *Server) registerK8sRoutes() {
	// SECURITY INVARIANT: Register /api/k8s/* and /ws/k8s ONLY on s.controlMux.
	// NEVER register them on s.gatewayMux so the Micro-VM remains strictly isolated.

	// Clusters & kubeconfig sources
	s.controlMux.Handle("GET /api/k8s/clusters", s.requireAuth(s.handleK8sListClusters))
	s.controlMux.Handle("POST /api/k8s/clusters/{id}/connect", s.requireAuth(s.handleK8sConnectCluster))
	s.controlMux.Handle("POST /api/k8s/clusters/{id}/disconnect", s.requireAuth(s.handleK8sDisconnectCluster))
	s.controlMux.Handle("PUT /api/k8s/clusters/{id}/prefs", s.requireAuth(s.handleK8sUpdateClusterPrefs))

	s.controlMux.Handle("GET /api/k8s/sources", s.requireAuth(s.handleK8sListSources))
	s.controlMux.Handle("POST /api/k8s/sources", s.requireAuth(s.handleK8sAddSource))
	s.controlMux.Handle("POST /api/k8s/sources/import", s.requireAuth(s.handleK8sImportSource))
	s.controlMux.Handle("DELETE /api/k8s/sources/{id}", s.requireAuth(s.handleK8sDeleteSource))
	s.controlMux.Handle("POST /api/k8s/sources/rescan", s.requireAuth(s.handleK8sRescanSources))

	// Stream leases, WebSocket multiplex hub (/ws/k8s), and OS-resume reestablish
	s.controlMux.Handle("POST /api/k8s/stream-leases", s.requireAuth(s.handleK8sIssueStreamLease))
	s.controlMux.Handle("POST /api/k8s/reestablish", s.requireAuth(s.handleK8sReestablish))
	s.controlMux.HandleFunc("/ws/k8s", s.handleK8sWS)

	// Discovery, overview, namespaces, resources, logs
	s.controlMux.Handle("GET /api/k8s/clusters/{id}/overview", s.requireAuth(s.handleK8sClusterOverview))
	s.controlMux.Handle("GET /api/k8s/clusters/{id}/capabilities", s.requireAuth(s.handleK8sCapabilities))
	s.controlMux.Handle("GET /api/k8s/clusters/{id}/namespaces", s.requireAuth(s.handleK8sListNamespaces))
	s.controlMux.Handle("POST /api/k8s/clusters/{id}/resources/list", s.requireAuth(s.handleK8sListResources))
	s.controlMux.Handle("POST /api/k8s/clusters/{id}/resources/get", s.requireAuth(s.handleK8sGetResource))
	s.controlMux.Handle("POST /api/k8s/clusters/{id}/pods/{namespace}/{pod}/logs", s.requireAuth(s.handleK8sPodLogs))

	// SSA dry-run diff, apply, and resource lifecycle actions
	s.controlMux.Handle("POST /api/k8s/clusters/{id}/ssa-diff", s.requireAuth(s.handleK8sSsaDiff))
	s.controlMux.Handle("POST /api/k8s/clusters/{id}/apply", s.requireAuth(s.handleK8sApplyYAML))
	s.controlMux.Handle("POST /api/k8s/clusters/{id}/actions", s.requireAuth(s.handleK8sExecuteAction))
	s.controlMux.Handle("POST /api/k8s/clusters/{id}/rollout-history", s.requireAuth(s.handleK8sRolloutHistory))

	// Port-forwards
	s.controlMux.Handle("GET /api/k8s/port-forwards", s.requireAuth(s.handleK8sListPortForwards))
	s.controlMux.Handle("POST /api/k8s/port-forwards", s.requireAuth(s.handleK8sStartPortForward))
	s.controlMux.Handle("DELETE /api/k8s/port-forwards/{id}", s.requireAuth(s.handleK8sStopPortForward))

	// Helm v3 SDK
	s.controlMux.Handle("GET /api/k8s/clusters/{id}/helm/releases", s.requireAuth(s.handleK8sHelmListReleases))
	s.controlMux.Handle("GET /api/k8s/clusters/{id}/helm/releases/{namespace}/{name}", s.requireAuth(s.handleK8sHelmReleaseDetail))
	s.controlMux.Handle("GET /api/k8s/clusters/{id}/helm/releases/{namespace}/{name}/revisions/{revision}", s.requireAuth(s.handleK8sHelmRevisionDetail))
	s.controlMux.Handle("POST /api/k8s/clusters/{id}/helm/diff", s.requireAuth(s.handleK8sHelmDiff))
	s.controlMux.Handle("POST /api/k8s/clusters/{id}/helm/install", s.requireAuth(s.handleK8sHelmInstall))
	s.controlMux.Handle("POST /api/k8s/clusters/{id}/helm/upgrade", s.requireAuth(s.handleK8sHelmUpgrade))
	s.controlMux.Handle("POST /api/k8s/clusters/{id}/helm/rollback", s.requireAuth(s.handleK8sHelmRollback))
	s.controlMux.Handle("DELETE /api/k8s/clusters/{id}/helm/releases/{namespace}/{name}", s.requireAuth(s.handleK8sHelmUninstall))
	s.controlMux.Handle("GET /api/k8s/clusters/{id}/helm/charts", s.requireAuth(s.handleK8sHelmListCharts))
	s.controlMux.Handle("GET /api/k8s/helm/repos", s.requireAuth(s.handleK8sHelmListRepos))
	s.controlMux.Handle("POST /api/k8s/helm/repos", s.requireAuth(s.handleK8sHelmAddRepo))
	s.controlMux.Handle("DELETE /api/k8s/helm/repos/{name}", s.requireAuth(s.handleK8sHelmRemoveRepo))
	s.controlMux.Handle("POST /api/k8s/helm/repos/update", s.requireAuth(s.handleK8sHelmUpdateRepos))

	// Metrics
	s.controlMux.Handle("POST /api/k8s/clusters/{id}/metrics", s.requireAuth(s.handleK8sMetrics))
	s.controlMux.Handle("GET /api/k8s/clusters/{id}/metrics/snapshot", s.requireAuth(s.handleK8sMetricsSnapshot))

	// Unified K8s UI + MCP Audit Log
	s.controlMux.Handle("GET /api/k8s/audit", s.requireAuth(s.handleK8sAuditLogs))
}

func (s *Server) k8sUnavailable(w http.ResponseWriter, ready bool) bool {
	if s.k8s != nil && ready {
		return false
	}
	writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "kubernetes engine not configured"})
	return true
}

// --- Clusters & Sources ---

func (s *Server) handleK8sListClusters(w http.ResponseWriter, _ *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Clusters != nil) {
		return
	}
	clusters := s.k8s.Clusters.ListClusterSummaries()
	if clusters == nil {
		clusters = []types.ClusterSummary{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"clusters": clusters})
}

func (s *Server) handleK8sConnectCluster(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Clusters != nil) {
		return
	}
	id := r.PathValue("id")
	summary, err := s.k8s.Clusters.Connect(r.Context(), id)
	if err != nil && summary.ID == "" {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, summary)
}

func (s *Server) handleK8sDisconnectCluster(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Clusters != nil) {
		return
	}
	id := r.PathValue("id")
	if err := s.k8s.Clusters.Disconnect(r.Context(), id); err != nil {
		writeK8sErr(w, err)
		return
	}
	if s.k8s.Multiplexer != nil {
		s.k8s.Multiplexer.StopCluster(id)
	}
	summary, ok := s.k8s.Clusters.GetClusterSummary(id)
	if !ok {
		writeErr(w, http.StatusNotFound, errors.New("cluster not found"))
		return
	}
	writeJSON(w, http.StatusOK, summary)
}

func (s *Server) handleK8sUpdateClusterPrefs(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Clusters != nil) {
		return
	}
	var patch types.ClusterPrefsUpdate
	if err := json.NewDecoder(r.Body).Decode(&patch); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	id := r.PathValue("id")
	start := time.Now()
	summary, err := s.k8s.Clusters.UpdateClusterPrefs(r.Context(), id, patch)
	s.recordK8sUIAudit(id, "update_cluster_prefs", "mutating", fmt.Sprintf("cluster=%s", id), time.Since(start).Milliseconds(), err)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, summary)
}

func (s *Server) handleK8sListSources(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Kubeconfig != nil) {
		return
	}
	sources, err := s.k8s.Kubeconfig.ListSources(r.Context())
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	if sources == nil {
		sources = []types.KubeconfigSource{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"sources": sources})
}

func (s *Server) handleK8sAddSource(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Kubeconfig != nil) {
		return
	}
	var req struct {
		Kind  string `json:"kind"`
		Path  string `json:"path"`
		Label string `json:"label"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	start := time.Now()
	src, err := s.k8s.Kubeconfig.AddSource(r.Context(), req.Kind, req.Path, req.Label)
	s.recordK8sUIAudit("", "add_source", "mutating", fmt.Sprintf("kind=%s path=%s", req.Kind, req.Path), time.Since(start).Milliseconds(), err)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, src)
}

func (s *Server) handleK8sImportSource(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Kubeconfig != nil && s.k8s.Clusters != nil) {
		return
	}
	var req struct {
		Name string `json:"name"`
		YAML string `json:"yaml"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if strings.TrimSpace(req.Name) == "" {
		writeErr(w, http.StatusBadRequest, errors.New("name is required"))
		return
	}
	if strings.TrimSpace(req.YAML) == "" {
		writeErr(w, http.StatusBadRequest, errors.New("yaml is required"))
		return
	}
	start := time.Now()
	src, err := s.k8s.Kubeconfig.ImportYAML(r.Context(), req.Name, req.YAML)
	s.recordK8sUIAudit("", "import_source", "mutating", fmt.Sprintf("name=%s (%d bytes)", req.Name, len(req.YAML)), time.Since(start).Milliseconds(), err)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	clusters := s.k8s.Clusters.ListClusterSummaries()
	if clusters == nil {
		clusters = []types.ClusterSummary{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"source":   src,
		"clusters": clusters,
	})
}

func (s *Server) handleK8sDeleteSource(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Kubeconfig != nil) {
		return
	}
	sourceID := r.PathValue("id")
	start := time.Now()
	err := s.k8s.Kubeconfig.RemoveSource(r.Context(), sourceID)
	s.recordK8sUIAudit("", "delete_source", "destructive", fmt.Sprintf("sourceId=%s", sourceID), time.Since(start).Milliseconds(), err)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true, "deleted": true})
}

func (s *Server) handleK8sRescanSources(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Kubeconfig != nil && s.k8s.Clusters != nil) {
		return
	}
	if err := s.k8s.Kubeconfig.Rescan(r.Context()); err != nil {
		writeK8sErr(w, err)
		return
	}
	clusters := s.k8s.Clusters.ListClusterSummaries()
	if clusters == nil {
		clusters = []types.ClusterSummary{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"clusters": clusters})
}

// --- Stream Leases, /ws/k8s, Reestablish ---

func (s *Server) handleK8sIssueStreamLease(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.WSHub != nil) {
		return
	}
	var req struct {
		ClusterID string `json:"clusterId"`
	}
	if err := decodeOptionalJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}

	host := strings.TrimSpace(r.Host)
	if host == "" {
		host = s.controlAddr
	}
	if host == "" {
		host = "127.0.0.1"
	}
	scheme := "ws"
	if r.TLS != nil {
		scheme = "wss"
	}
	wsURL := scheme + "://" + host + "/ws/k8s"

	lease, err := s.k8s.WSHub.IssueStreamLease(req.ClusterID, wsURL)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, lease)
}

func (s *Server) handleK8sWS(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.WSHub != nil) {
		return
	}
	s.k8s.WSHub.HandleWS(w, r)
}

func (s *Server) handleK8sReestablish(w http.ResponseWriter, _ *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Clusters != nil) {
		return
	}
	s.k8s.Clusters.ReestablishAll()
	if s.k8s.Multiplexer != nil {
		s.k8s.Multiplexer.ReestablishAll()
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// --- Overview, Capabilities, Namespaces, Resources ---

func (s *Server) handleK8sClusterOverview(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Clusters != nil) {
		return
	}
	id := r.PathValue("id")
	ov, err := s.k8s.Clusters.GetClusterOverview(r.Context(), id)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	if s.k8s.Metrics != nil {
		cpuPtr, memPtr, src := s.k8s.Metrics.GetClusterUsageSummary(r.Context(), id)
		if src != "" {
			ov.MetricsSource = src
		}
		if cpuPtr != nil {
			ov.CPUUsageCores = cpuPtr
		}
		if memPtr != nil {
			ov.MemoryUsageBytes = memPtr
		}
	}
	writeJSON(w, http.StatusOK, ov)
}

func (s *Server) handleK8sCapabilities(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Clusters != nil) {
		return
	}
	id := r.PathValue("id")
	if r.URL.Query().Get("forceRefresh") == "true" {
		s.k8s.Clusters.InvalidateCapabilities(id)
	}
	caps, err := s.k8s.Clusters.GetCapabilities(r.Context(), id)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, caps)
}

func (s *Server) handleK8sListNamespaces(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Clusters != nil) {
		return
	}
	nss, err := s.k8s.Clusters.ListNamespaces(r.Context(), r.PathValue("id"))
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	if nss == nil {
		nss = []string{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"namespaces": nss})
}

func (s *Server) handleK8sListResources(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Multiplexer != nil) {
		return
	}
	var req struct {
		GVR           string   `json:"gvr"`
		Namespaces    []string `json:"namespaces"`
		FieldSelector string   `json:"fieldSelector"`
		LabelSelector string   `json:"labelSelector"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	gvr, err := types.ParseGVR(req.GVR)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if len(req.Namespaces) > 0 {
		gvr.Namespaced = true
	}
	items, err := s.k8s.Multiplexer.ListResourcesWithOptions(
		r.Context(),
		r.PathValue("id"),
		gvr,
		req.Namespaces,
		strings.TrimSpace(req.FieldSelector),
		strings.TrimSpace(req.LabelSelector),
	)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	if items == nil {
		items = []types.CompactItem{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleK8sGetResource(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Multiplexer != nil) {
		return
	}
	var req struct {
		GVR           string `json:"gvr"`
		Name          string `json:"name"`
		Namespace     string `json:"namespace"`
		RevealSecrets bool   `json:"revealSecrets"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	gvr, err := types.ParseGVR(req.GVR)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if strings.TrimSpace(req.Name) == "" {
		writeErr(w, http.StatusBadRequest, errors.New("name is required"))
		return
	}
	if req.Namespace != "" {
		gvr.Namespaced = true
	}
	id := r.PathValue("id")
	u, err := s.k8s.Multiplexer.GetResource(r.Context(), id, gvr, req.Namespace, req.Name)
	if err != nil {
		if apierrors.IsNotFound(err) {
			writeJSON(w, http.StatusOK, map[string]any{"item": nil})
			return
		}
		writeK8sErr(w, err)
		return
	}
	var cols []types.PrinterColumn
	if s.k8s.CRDs != nil {
		cols = s.k8s.CRDs.LookupPrinterColumns(id, gvr)
	}
	item := watch.ProjectCompactItem(u, gvr, cols)
	rawSource := u
	if gvr.String() == "v1/secrets" {
		sizes := computeSecretDataSizes(u.Object)
		if item.Summary == nil {
			item.Summary = make(map[string]any)
		}
		item.Summary["secretDataSizes"] = sizes
		if !req.RevealSecrets {
			rawSource = redactSecretCopy(u)
			item.Annotations = watch.StripSensitiveSecretAnnotations(item.Annotations)
			item.Summary["secretRedacted"] = true
		} else {
			item.Summary["secretRedacted"] = false
		}
	}
	if rawBytes, mErr := json.Marshal(rawSource.Object); mErr == nil {
		item.Raw = rawBytes
	}
	writeJSON(w, http.StatusOK, map[string]any{"item": item})
}

func computeSecretDataSizes(obj map[string]any) map[string]int {
	sizes := make(map[string]int)
	if dataMap, ok := obj["data"].(map[string]any); ok {
		for k, v := range dataMap {
			if s, ok := v.(string); ok {
				if decoded, err := base64.StdEncoding.DecodeString(s); err == nil {
					sizes[k] = len(decoded)
				} else {
					sizes[k] = len(s)
				}
			}
		}
	}
	if strMap, ok := obj["stringData"].(map[string]any); ok {
		for k, v := range strMap {
			if s, ok := v.(string); ok {
				sizes[k] = len(s)
			}
		}
	}
	return sizes
}

func redactSecretCopy(u *unstructured.Unstructured) *unstructured.Unstructured {
	copied := u.DeepCopy()
	if dataMap, ok := copied.Object["data"].(map[string]any); ok {
		for k := range dataMap {
			dataMap[k] = "<REDACTED>"
		}
	}
	if strMap, ok := copied.Object["stringData"].(map[string]any); ok {
		for k := range strMap {
			strMap[k] = "<REDACTED>"
		}
	}
	if metaMap, ok := copied.Object["metadata"].(map[string]any); ok {
		if annMap, ok := metaMap["annotations"].(map[string]any); ok {
			for k := range annMap {
				if watch.IsSensitiveSecretAnnotation(k) {
					delete(annMap, k)
				}
			}
		}
	}
	return copied
}

func (s *Server) handleK8sPodLogs(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Logs != nil) {
		return
	}
	var req struct {
		Container string `json:"container"`
		TailLines int64  `json:"tailLines"`
		Previous  bool   `json:"previous"`
	}
	if err := decodeOptionalJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	tail := req.TailLines
	if tail <= 0 {
		tail = 200
	}
	if tail > 2000 {
		tail = 2000
	}
	entries, err := s.k8s.Logs.FetchRecentLogs(
		r.Context(),
		r.PathValue("id"),
		r.PathValue("namespace"),
		r.PathValue("pod"),
		req.Container,
		tail,
		req.Previous,
	)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	if entries == nil {
		entries = []types.LogEntry{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": entries})
}

// --- SSA Diff, Apply, Actions ---

func (s *Server) handleK8sSsaDiff(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Applier != nil) {
		return
	}
	var req types.SsaDiffRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	req.ClusterID = r.PathValue("id")
	res, err := s.k8s.Applier.SsaDiff(r.Context(), req)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleK8sApplyYAML(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Applier != nil) {
		return
	}
	var req types.ApplyYamlRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	req.ClusterID = r.PathValue("id")
	start := time.Now()
	res, err := s.k8s.Applier.ApplyYAML(r.Context(), req)
	targetSummary := fmt.Sprintf("apply yaml ns=%s fieldManager=%s force=%v (%d bytes)", req.Namespace, req.FieldManager, req.Force, len(req.YAML))
	if err == nil && len(res.AppliedResources) > 0 {
		parts := make([]string, 0, len(res.AppliedResources))
		for _, ar := range res.AppliedResources {
			if ar.Namespace != "" {
				parts = append(parts, fmt.Sprintf("%s/%s/%s (%s)", ar.Kind, ar.Namespace, ar.Name, ar.Action))
			} else {
				parts = append(parts, fmt.Sprintf("%s/%s (%s)", ar.Kind, ar.Name, ar.Action))
			}
		}
		targetSummary = strings.Join(parts, ", ")
	}
	auditErr := err
	if auditErr == nil && !res.OK && res.Error != "" {
		auditErr = errors.New(res.Error)
	}
	s.recordK8sUIAudit(req.ClusterID, "apply_yaml", "mutating", targetSummary, time.Since(start).Milliseconds(), auditErr)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleK8sExecuteAction(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Mutator != nil) {
		return
	}
	var req types.ActionRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	req.ClusterID = r.PathValue("id")
	riskTier := "mutating"
	switch req.Action {
	case "delete", "force_delete", "force_finalize", "drain":
		riskTier = "destructive"
	}
	target := req.Name
	if req.Namespace != "" {
		target = req.Namespace + "/" + req.Name
	}
	targetSummary := fmt.Sprintf("%s %s (%s)", req.Action, target, req.GVR)

	start := time.Now()
	res, err := s.k8s.Mutator.Execute(r.Context(), req)
	auditErr := err
	if auditErr == nil && !res.OK && res.Message != "" {
		auditErr = errors.New(res.Message)
	}
	s.recordK8sUIAudit(req.ClusterID, req.Action, riskTier, targetSummary, time.Since(start).Milliseconds(), auditErr)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleK8sRolloutHistory(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Mutator != nil) {
		return
	}
	var req struct {
		GVR       string `json:"gvr"`
		Namespace string `json:"namespace"`
		Name      string `json:"name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	gvr, err := types.ParseGVR(req.GVR)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if strings.TrimSpace(req.Namespace) == "" || strings.TrimSpace(req.Name) == "" {
		writeErr(w, http.StatusBadRequest, errors.New("namespace and name are required"))
		return
	}
	revisions, err := s.k8s.Mutator.GetRolloutHistory(r.Context(), r.PathValue("id"), gvr, req.Namespace, req.Name)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	if revisions == nil {
		revisions = []types.RolloutRevision{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"revisions": revisions})
}

// --- Port-Forwards ---

func (s *Server) handleK8sListPortForwards(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.PortForwards != nil) {
		return
	}
	list := s.k8s.PortForwards.List(r.URL.Query().Get("clusterId"))
	if list == nil {
		list = []types.PortForwardInfo{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"portForwards": list})
}

func (s *Server) handleK8sStartPortForward(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.PortForwards != nil) {
		return
	}
	var req types.StartPortForwardRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	start := time.Now()
	info, err := s.k8s.PortForwards.Start(r.Context(), req)
	targetSummary := fmt.Sprintf("%s/%s/%s -> :%d", req.Namespace, req.TargetType, req.TargetName, req.RemotePort)
	s.recordK8sUIAudit(req.ClusterID, "port_forward_start", "mutating", targetSummary, time.Since(start).Milliseconds(), err)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, info)
}

func (s *Server) handleK8sStopPortForward(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.PortForwards != nil) {
		return
	}
	forwardID := r.PathValue("id")
	clusterID := ""
	targetSummary := fmt.Sprintf("forwardId=%s", forwardID)
	for _, pf := range s.k8s.PortForwards.List("") {
		if pf.ID == forwardID {
			clusterID = pf.ClusterID
			targetSummary = fmt.Sprintf("%s/%s/%s (:%d -> :%d)", pf.Namespace, pf.TargetType, pf.TargetName, pf.LocalPort, pf.RemotePort)
			break
		}
	}
	start := time.Now()
	err := s.k8s.PortForwards.Stop(forwardID)
	s.recordK8sUIAudit(clusterID, "port_forward_stop", "mutating", targetSummary, time.Since(start).Milliseconds(), err)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true, "stopped": true})
}

// --- Helm ---

func (s *Server) handleK8sHelmListReleases(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Helm != nil) {
		return
	}
	rels, err := s.k8s.Helm.ListReleases(r.Context(), r.PathValue("id"), r.URL.Query().Get("namespace"))
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	if rels == nil {
		rels = []types.HelmRelease{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"releases": rels})
}

func (s *Server) handleK8sHelmReleaseDetail(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Helm != nil) {
		return
	}
	det, err := s.k8s.Helm.GetReleaseDetail(r.Context(), r.PathValue("id"), r.PathValue("namespace"), r.PathValue("name"))
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, det)
}

func (s *Server) handleK8sHelmRevisionDetail(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Helm != nil) {
		return
	}
	rev, err := strconv.Atoi(r.PathValue("revision"))
	if err != nil || rev <= 0 {
		writeErr(w, http.StatusBadRequest, errors.New("invalid revision: must be a positive integer"))
		return
	}
	det, err := s.k8s.Helm.GetRevisionDetail(r.Context(), r.PathValue("id"), r.PathValue("namespace"), r.PathValue("name"), rev)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, det)
}

func (s *Server) handleK8sHelmDiff(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Helm != nil) {
		return
	}
	var req types.HelmUpgradeRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	req.ClusterID = r.PathValue("id")
	res, err := s.k8s.Helm.PreviewUpgradeDiffDetail(r.Context(), req)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleK8sHelmInstall(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Helm != nil) {
		return
	}
	var req types.HelmInstallRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	req.ClusterID = r.PathValue("id")
	start := time.Now()
	rel, err := s.k8s.Helm.InstallChart(r.Context(), req)
	targetSummary := fmt.Sprintf("release=%s/%s chart=%s", req.Namespace, req.ReleaseName, req.Chart)
	s.recordK8sUIAudit(req.ClusterID, "helm_install", "mutating", targetSummary, time.Since(start).Milliseconds(), err)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, rel)
}

func (s *Server) handleK8sHelmUpgrade(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Helm != nil) {
		return
	}
	var req types.HelmUpgradeRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	req.ClusterID = r.PathValue("id")
	start := time.Now()
	rel, err := s.k8s.Helm.UpgradeRelease(r.Context(), req)
	targetSummary := fmt.Sprintf("release=%s/%s chart=%s", req.Namespace, req.ReleaseName, req.Chart)
	s.recordK8sUIAudit(req.ClusterID, "helm_upgrade", "mutating", targetSummary, time.Since(start).Milliseconds(), err)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, rel)
}

func (s *Server) handleK8sHelmRollback(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Helm != nil) {
		return
	}
	var req types.HelmRollbackRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	id := r.PathValue("id")
	req.ClusterID = id
	start := time.Now()
	err := s.k8s.Helm.RollbackRelease(r.Context(), req)
	targetSummary := fmt.Sprintf("release=%s/%s rev=%d", req.Namespace, req.ReleaseName, req.Revision)
	s.recordK8sUIAudit(id, "helm_rollback", "mutating", targetSummary, time.Since(start).Milliseconds(), err)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	det, err := s.k8s.Helm.GetReleaseDetail(r.Context(), id, req.Namespace, req.ReleaseName)
	if err == nil {
		writeJSON(w, http.StatusOK, det.HelmRelease)
		return
	}
	writeJSON(w, http.StatusOK, types.HelmRelease{
		Name:      req.ReleaseName,
		Namespace: req.Namespace,
		ClusterID: id,
		Revision:  req.Revision,
		Status:    "deployed",
	})
}

func (s *Server) handleK8sHelmUninstall(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Helm != nil) {
		return
	}
	clusterID := r.PathValue("id")
	namespace := r.PathValue("namespace")
	name := r.PathValue("name")
	start := time.Now()
	info, err := s.k8s.Helm.UninstallRelease(r.Context(), clusterID, namespace, name)
	targetSummary := fmt.Sprintf("release=%s/%s", namespace, name)
	s.recordK8sUIAudit(clusterID, "helm_uninstall", "destructive", targetSummary, time.Since(start).Milliseconds(), err)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "uninstalled": true, "info": info})
}

func (s *Server) handleK8sHelmListCharts(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Helm != nil) {
		return
	}
	charts, err := s.k8s.Helm.ListCharts(r.Context(), r.PathValue("id"), r.URL.Query().Get("query"))
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	if charts == nil {
		charts = []types.HelmChart{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"charts": charts})
}

func (s *Server) handleK8sHelmListRepos(w http.ResponseWriter, _ *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Helm != nil) {
		return
	}
	repos, err := s.k8s.Helm.ListRepos()
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	if repos == nil {
		repos = []types.HelmRepo{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"repos": repos})
}

func (s *Server) handleK8sHelmAddRepo(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Helm != nil) {
		return
	}
	var req types.HelmAddRepoRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	start := time.Now()
	added, err := s.k8s.Helm.AddRepo(r.Context(), req)
	s.recordK8sUIAudit("", "helm_add_repo", "mutating", fmt.Sprintf("repo=%s url=%s", req.Name, helm.StripURLUserinfo(req.URL)), time.Since(start).Milliseconds(), err)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, added)
}

func (s *Server) handleK8sHelmRemoveRepo(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Helm != nil) {
		return
	}
	repoName := r.PathValue("name")
	start := time.Now()
	err := s.k8s.Helm.RemoveRepo(repoName)
	s.recordK8sUIAudit("", "helm_remove_repo", "destructive", fmt.Sprintf("repo=%s", repoName), time.Since(start).Milliseconds(), err)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true, "deleted": true})
}

func (s *Server) handleK8sHelmUpdateRepos(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Helm != nil) {
		return
	}
	start := time.Now()
	res, err := s.k8s.Helm.UpdateRepos(r.Context())
	auditErr := err
	if auditErr == nil && !res.OK && len(res.Errors) > 0 {
		auditErr = fmt.Errorf("%d helm repo(s) failed update", len(res.Errors))
	}
	s.recordK8sUIAudit("", "helm_update_repos", "mutating", fmt.Sprintf("updated=%d", len(res.Updated)), time.Since(start).Milliseconds(), auditErr)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

// --- Metrics ---

func (s *Server) handleK8sMetrics(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Metrics != nil) {
		return
	}
	var req types.MetricsQuery
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	req.ClusterID = r.PathValue("id")
	res, err := s.k8s.Metrics.Query(r.Context(), req)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleK8sMetricsSnapshot(w http.ResponseWriter, r *http.Request) {
	if s.k8sUnavailable(w, s.k8s != nil && s.k8s.Metrics != nil) {
		return
	}
	res, err := s.k8s.Metrics.GetSnapshot(
		r.Context(),
		r.PathValue("id"),
		r.URL.Query().Get("scope"),
		r.URL.Query().Get("namespace"),
	)
	if err != nil {
		writeK8sErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

// --- Unified K8s UI + MCP Audit Logging ---

var mcpClusterIDRegex = regexp.MustCompile(`"clusterId"\s*:\s*"([^"]+)"`)

func truncateAuditStr(s string, max int) string {
	if len(s) <= max {
		return s
	}
	return s[:max] + "..."
}

func (s *Server) recordK8sUIAudit(clusterID, action, riskTier, targetSummary string, durationMs int64, err error) {
	if s.store == nil {
		return
	}
	resultSummary := "ok"
	errText := ""
	if err != nil {
		errText = err.Error()
		resultSummary = truncateAuditStr(errText, 500)
	}
	entry := store.AuditLog{
		SessionID:     "k8s-ui:" + clusterID,
		Actor:         "ui",
		Action:        "k8s.ui." + action,
		ToolName:      "k8s_ui_" + action,
		RiskLevel:     riskTier,
		Decision:      "ui_confirmed",
		InputSummary:  truncateAuditStr(targetSummary, 1000),
		OutputSummary: resultSummary,
		DurationMs:    durationMs,
		ErrorText:     errText,
		CreatedAt:     time.Now().UTC(),
	}
	_, _ = s.store.InsertAuditLog(context.Background(), entry)
	if s.bus != nil {
		s.bus.Publish(eventbus.Event{
			Type:      eventbus.EventAuditLogged,
			SessionID: entry.SessionID,
			Payload:   entry,
		})
	}
}

func extractClusterIDFromAudit(l store.AuditLog) string {
	if strings.HasPrefix(l.SessionID, "k8s-ui:") {
		return strings.TrimPrefix(l.SessionID, "k8s-ui:")
	}
	if l.InputSummary != "" {
		var obj map[string]any
		if err := json.Unmarshal([]byte(l.InputSummary), &obj); err == nil {
			if cid, ok := obj["clusterId"].(string); ok {
				return cid
			}
		}
		if m := mcpClusterIDRegex.FindStringSubmatch(l.InputSummary); len(m) == 2 {
			return m[1]
		}
	}
	return ""
}

func (s *Server) handleK8sAuditLogs(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeJSON(w, http.StatusOK, map[string]any{"entries": []types.K8sAuditEntry{}})
		return
	}
	clusterFilter := strings.TrimSpace(r.URL.Query().Get("clusterId"))
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 {
		limit = 100
	}
	if limit > 500 {
		limit = 500
	}

	fetchLimit := limit * 4
	if fetchLimit < 500 {
		fetchLimit = 500
	}
	rawLogs, err := s.store.ListAuditLogs(r.Context(), "", fetchLimit)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}

	entries := make([]types.K8sAuditEntry, 0, limit)
	for _, l := range rawLogs {
		if !strings.HasPrefix(l.ToolName, "k8s_") {
			continue
		}
		entryClusterID := extractClusterIDFromAudit(l)
		if clusterFilter != "" && entryClusterID != clusterFilter {
			continue
		}
		actor := "mcp"
		if strings.HasPrefix(l.ToolName, "k8s_ui_") || l.Actor == "ui" {
			actor = "ui"
		}
		entries = append(entries, types.K8sAuditEntry{
			ID:            l.ID,
			Actor:         actor,
			ClusterID:     entryClusterID,
			ToolName:      l.ToolName,
			RiskTier:      l.RiskLevel,
			Decision:      l.Decision,
			ArgsSummary:   l.InputSummary,
			ResultSummary: l.OutputSummary,
			ErrorText:     l.ErrorText,
			DurationMs:    l.DurationMs,
			CreatedAt:     l.CreatedAt.UTC().Format(time.RFC3339),
		})
		if len(entries) >= limit {
			break
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": entries})
}

func decodeOptionalJSON(r *http.Request, dst any) error {
	if r.Body == nil {
		return nil
	}
	err := json.NewDecoder(r.Body).Decode(dst)
	if errors.Is(err, io.EOF) {
		return nil
	}
	return err
}

type k8sErrorResponse struct {
	Error      string   `json:"error"`
	Code       string   `json:"code"`
	HTTPStatus int      `json:"httpStatus"`
	K8sReason  string   `json:"k8sReason,omitempty"`
	Details    []string `json:"details,omitempty"`
	Retryable  bool     `json:"retryable"`
}

func extractK8sStatusMeta(err error) (string, []string) {
	var apiStatus apierrors.APIStatus
	if !errors.As(err, &apiStatus) {
		return "", nil
	}
	st := apiStatus.Status()
	reason := string(st.Reason)
	if st.Details == nil || len(st.Details.Causes) == 0 {
		return reason, nil
	}
	details := make([]string, 0, len(st.Details.Causes))
	for _, c := range st.Details.Causes {
		msg := strings.TrimSpace(c.Message)
		var part string
		switch {
		case c.Field != "" && msg != "":
			part = c.Field + ": " + msg
		case c.Field != "":
			part = c.Field
		case msg != "":
			part = msg
		case c.Type != "":
			part = string(c.Type)
		}
		if part != "" {
			details = append(details, part)
		}
	}
	if len(details) == 0 {
		details = nil
	}
	return reason, details
}

func classifyK8sErr(err error) k8sErrorResponse {
	msg := err.Error()
	low := strings.ToLower(msg)
	reason, details := extractK8sStatusMeta(err)

	status := http.StatusInternalServerError
	code := "INTERNAL"
	retryable := false

	switch {
	case apierrors.IsForbidden(err):
		status = http.StatusForbidden
		code = "FORBIDDEN"
	case apierrors.IsUnauthorized(err):
		status = http.StatusUnauthorized
		code = "UNAUTHORIZED"
	case errors.Is(err, store.ErrNotFound) || apierrors.IsNotFound(err):
		status = http.StatusNotFound
		code = "NOT_FOUND"
	case apierrors.IsConflict(err):
		status = http.StatusConflict
		code = "CONFLICT"
		retryable = true
	case apierrors.IsAlreadyExists(err):
		status = http.StatusConflict
		code = "ALREADY_EXISTS"
	case apierrors.IsInvalid(err):
		status = http.StatusUnprocessableEntity
		code = "INVALID"
	case apierrors.IsBadRequest(err):
		status = http.StatusBadRequest
		code = "INVALID"
	case errors.Is(err, actions.ErrPDBBlocked):
		status = http.StatusTooManyRequests
		code = "PDB_BLOCKED"
		retryable = true
	case apierrors.IsTooManyRequests(err):
		status = http.StatusTooManyRequests
		code = "RATE_LIMITED"
		retryable = true
	case apierrors.IsServerTimeout(err) || apierrors.IsTimeout(err) || errors.Is(err, context.DeadlineExceeded):
		status = http.StatusGatewayTimeout
		code = "TIMEOUT"
		retryable = true
	case isClusterOfflineErr(low):
		status = http.StatusServiceUnavailable
		code = "CLUSTER_OFFLINE"
		retryable = true
	case strings.Contains(low, "not found"):
		status = http.StatusNotFound
		code = "NOT_FOUND"
	case isValidationErr(low):
		status = http.StatusBadRequest
		code = "INVALID"
	}

	return k8sErrorResponse{
		Error:      msg,
		Code:       code,
		HTTPStatus: status,
		K8sReason:  reason,
		Details:    details,
		Retryable:  retryable,
	}
}

func isClusterOfflineErr(low string) bool {
	return strings.Contains(low, "is offline") ||
		strings.Contains(low, "unavailable (offline)") ||
		strings.Contains(low, "is disconnected") ||
		strings.Contains(low, "unavailable (disconnected)") ||
		strings.Contains(low, "not connected")
}

func isValidationErr(low string) bool {
	return strings.Contains(low, "is required") ||
		strings.Contains(low, "are required") ||
		strings.Contains(low, "invalid ") ||
		strings.Contains(low, "unsupported ") ||
		strings.Contains(low, "cannot remove built-in") ||
		strings.Contains(low, "must be")
}

func writeK8sErr(w http.ResponseWriter, err error) {
	if err == nil {
		return
	}
	resp := classifyK8sErr(err)
	writeJSON(w, resp.HTTPStatus, resp)
}

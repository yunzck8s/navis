package metrics

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
)

const (
	defaultMetricsCacheTTL  = 50 * time.Second
	defaultMaxHistoryPoints = 120
)

// MetricsResult mirrors K8sMetricsQueryResultSchema in packages/ipc-contract.
type MetricsResult struct {
	Source    string                `json:"source"` // prometheus | metrics-server | none
	Series    []types.MetricsSeries `json:"series"`
	SampledAt string                `json:"sampledAt"`
}

type usageSample struct {
	tsMs     int64
	cpuCores float64
	memBytes float64
}

type clusterMetricsSnapshot struct {
	fetchedAt  time.Time
	available  bool
	cluster    usageSample
	nodes      map[string]usageSample
	pods       map[string]usageSample // key: namespace + "/" + pod
	containers map[string]usageSample // key: namespace + "/" + pod + "/" + container
}

// Provider routes metrics queries to Prometheus (Priority 1) with automatic
// fallback to metrics-server /apis/metrics.k8s.io/v1beta1 (Priority 2, 50s
// cache TTL + 120-sample in-memory rolling ring history).
type Provider struct {
	clients    types.ClusterClientProvider
	prom       *PromClient
	cacheTTL   time.Duration
	maxHistory int
	nowFn      func() time.Time

	mu      sync.Mutex
	cache   map[string]clusterMetricsSnapshot
	history map[string][]usageSample
}

// NewProvider creates a Metrics Provider backed by ClusterClientProvider.
func NewProvider(clients types.ClusterClientProvider) *Provider {
	return &Provider{
		clients:    clients,
		prom:       NewPromClient(clients),
		cacheTTL:   defaultMetricsCacheTTL,
		maxHistory: defaultMaxHistoryPoints,
		nowFn:      time.Now,
		cache:      make(map[string]clusterMetricsSnapshot),
		history:    make(map[string][]usageSample),
	}
}

// Query returns CPU/Memory time-series metrics for a cluster, node, or pod.
func (p *Provider) Query(ctx context.Context, req types.MetricsQuery) (MetricsResult, error) {
	if p.clients == nil {
		return MetricsResult{}, errors.New("cluster client provider is nil")
	}
	if strings.TrimSpace(req.ClusterID) == "" {
		return MetricsResult{}, errors.New("clusterId is required")
	}
	now := p.nowFn().UTC()

	// Priority 1: Prometheus Service via K8s API Service Proxy
	if p.prom != nil {
		series, found, err := p.prom.QueryRange(ctx, req)
		if found && err == nil && len(series) > 0 {
			return MetricsResult{
				Source:    "prometheus",
				Series:    series,
				SampledAt: now.Format(time.RFC3339),
			}, nil
		}
	}

	// Priority 2: metrics-server (/apis/metrics.k8s.io/v1beta1/{nodes,pods})
	snap, err := p.getOrRefreshSnapshot(ctx, req.ClusterID, now)
	if err != nil || !snap.available {
		return MetricsResult{
			Source:    "none",
			Series:    []types.MetricsSeries{},
			SampledAt: now.Format(time.RFC3339),
		}, nil
	}

	histKey := historyKey(req)
	p.mu.Lock()
	samples := append([]usageSample(nil), p.history[histKey]...)
	p.mu.Unlock()

	if req.RangeSeconds > 0 {
		cutoff := now.Add(-time.Duration(req.RangeSeconds) * time.Second).UnixMilli()
		filtered := samples[:0]
		for _, s := range samples {
			if s.tsMs >= cutoff {
				filtered = append(filtered, s)
			}
		}
		samples = filtered
	}

	metricKind := strings.ToLower(strings.TrimSpace(req.Metric))
	if metricKind == "" {
		metricKind = "both"
	}

	series := make([]types.MetricsSeries, 0, 2)
	if metricKind == "cpu" || metricKind == "both" {
		pts := make([]types.MetricsPoint, 0, len(samples))
		for _, s := range samples {
			pts = append(pts, types.MetricsPoint{TimestampMs: s.tsMs, Value: s.cpuCores})
		}
		series = append(series, types.MetricsSeries{
			Name:   "cpu",
			Unit:   "cores",
			Source: "metrics-server",
			Points: pts,
		})
	}
	if metricKind == "memory" || metricKind == "both" {
		pts := make([]types.MetricsPoint, 0, len(samples))
		for _, s := range samples {
			pts = append(pts, types.MetricsPoint{TimestampMs: s.tsMs, Value: s.memBytes})
		}
		series = append(series, types.MetricsSeries{
			Name:   "memory",
			Unit:   "bytes",
			Source: "metrics-server",
			Points: pts,
		})
	}

	return MetricsResult{
		Source:    "metrics-server",
		Series:    series,
		SampledAt: now.Format(time.RFC3339),
	}, nil
}

// GetClusterUsageSummary returns the latest cluster-wide CPU (cores) and Memory
// (bytes) usage totals along with the active metrics source ("prometheus",
// "metrics-server", or "none") for ClusterOverview.
func (p *Provider) GetClusterUsageSummary(ctx context.Context, clusterID string) (*float64, *float64, string) {
	res, err := p.Query(ctx, types.MetricsQuery{
		ClusterID:    clusterID,
		Scope:        "cluster",
		Metric:       "both",
		RangeSeconds: 300,
		StepSeconds:  30,
	})
	if err != nil || res.Source == "none" {
		return nil, nil, "none"
	}
	var cpuPtr, memPtr *float64
	for _, s := range res.Series {
		if len(s.Points) == 0 {
			continue
		}
		val := s.Points[len(s.Points)-1].Value
		switch s.Name {
		case "cpu":
			cpuPtr = &val
		case "memory":
			memPtr = &val
		}
	}
	return cpuPtr, memPtr, res.Source
}

// GetSnapshot returns a cached batch point-in-time CPU/Memory snapshot for
// all nodes (scope="nodes") or pods (scope="pods", optionally filtered by namespace).
// Reuses the 50s getOrRefreshSnapshot cache to avoid N+1 API calls.
func (p *Provider) GetSnapshot(ctx context.Context, clusterID, scope, namespace string) (types.MetricsSnapshotResult, error) {
	if p.clients == nil {
		return types.MetricsSnapshotResult{}, errors.New("cluster client provider is nil")
	}
	if strings.TrimSpace(clusterID) == "" {
		return types.MetricsSnapshotResult{}, errors.New("clusterId is required")
	}
	normScope := strings.ToLower(strings.TrimSpace(scope))
	if normScope != "nodes" && normScope != "pods" {
		return types.MetricsSnapshotResult{}, fmt.Errorf("invalid metrics snapshot scope %q: must be nodes or pods", scope)
	}

	now := p.nowFn().UTC()
	snap, err := p.getOrRefreshSnapshot(ctx, clusterID, now)
	if err != nil || !snap.available {
		return types.MetricsSnapshotResult{
			Source:    "none",
			SampledAt: now.Format(time.RFC3339),
			Items:     map[string]types.MetricsSnapshotItem{},
		}, nil
	}

	items := make(map[string]types.MetricsSnapshotItem)
	switch normScope {
	case "nodes":
		for k, v := range snap.nodes {
			items[k] = types.MetricsSnapshotItem{
				CpuCores:    v.cpuCores,
				MemoryBytes: v.memBytes,
				TsMs:        v.tsMs,
			}
		}
	case "pods":
		ns := strings.TrimSpace(namespace)
		prefix := ""
		if ns != "" {
			prefix = ns + "/"
		}
		for k, v := range snap.pods {
			if prefix != "" && !strings.HasPrefix(k, prefix) {
				continue
			}
			items[k] = types.MetricsSnapshotItem{
				CpuCores:    v.cpuCores,
				MemoryBytes: v.memBytes,
				TsMs:        v.tsMs,
			}
		}
	}

	sampledAt := snap.fetchedAt.UTC().Format(time.RFC3339)
	if snap.fetchedAt.IsZero() {
		sampledAt = now.Format(time.RFC3339)
	}
	return types.MetricsSnapshotResult{
		Source:    "metrics-server",
		SampledAt: sampledAt,
		Items:     items,
	}, nil
}

func (p *Provider) getOrRefreshSnapshot(ctx context.Context, clusterID string, now time.Time) (clusterMetricsSnapshot, error) {
	p.mu.Lock()
	cached, ok := p.cache[clusterID]
	if ok && now.Sub(cached.fetchedAt) < p.cacheTTL {
		p.mu.Unlock()
		return cached, nil
	}
	p.mu.Unlock()

	release := p.clients.MarkClusterUsed(clusterID)
	defer release()

	restCfg, clientset, _, err := p.clients.GetClusterConfig(ctx, clusterID)
	if err != nil {
		return clusterMetricsSnapshot{}, err
	}

	tsMs := now.UnixMilli()
	nodesRaw, nodeErr := fetchMetricsAPI(ctx, restCfg, clientset, "/apis/metrics.k8s.io/v1beta1/nodes")
	podsRaw, podErr := fetchMetricsAPI(ctx, restCfg, clientset, "/apis/metrics.k8s.io/v1beta1/pods")
	if nodeErr != nil && podErr != nil {
		snap := clusterMetricsSnapshot{fetchedAt: now, available: false}
		p.mu.Lock()
		p.cache[clusterID] = snap
		p.mu.Unlock()
		return snap, nodeErr
	}

	snap := clusterMetricsSnapshot{
		fetchedAt:  now,
		available:  true,
		nodes:      make(map[string]usageSample),
		pods:       make(map[string]usageSample),
		containers: make(map[string]usageSample),
	}

	var totalCPU, totalMem float64
	if nodeErr == nil {
		var nodeList nodeMetricsList
		if uErr := json.Unmarshal(nodesRaw, &nodeList); uErr == nil {
			for _, item := range nodeList.Items {
				cpu := parseCPUCores(item.Usage.CPU)
				mem := parseMemoryBytes(item.Usage.Memory)
				totalCPU += cpu
				totalMem += mem
				snap.nodes[item.Metadata.Name] = usageSample{tsMs: tsMs, cpuCores: cpu, memBytes: mem}
			}
		}
	}

	var podTotalCPU, podTotalMem float64
	if podErr == nil {
		var podList podMetricsList
		if uErr := json.Unmarshal(podsRaw, &podList); uErr == nil {
			for _, item := range podList.Items {
				var pCPU, pMem float64
				for _, c := range item.Containers {
					cCPU := parseCPUCores(c.Usage.CPU)
					cMem := parseMemoryBytes(c.Usage.Memory)
					pCPU += cCPU
					pMem += cMem
					ck := item.Metadata.Namespace + "/" + item.Metadata.Name + "/" + c.Name
					snap.containers[ck] = usageSample{tsMs: tsMs, cpuCores: cCPU, memBytes: cMem}
				}
				podTotalCPU += pCPU
				podTotalMem += pMem
				pk := item.Metadata.Namespace + "/" + item.Metadata.Name
				snap.pods[pk] = usageSample{tsMs: tsMs, cpuCores: pCPU, memBytes: pMem}
			}
		}
	}

	if len(snap.nodes) == 0 && len(snap.pods) > 0 {
		totalCPU = podTotalCPU
		totalMem = podTotalMem
	}
	snap.cluster = usageSample{tsMs: tsMs, cpuCores: totalCPU, memBytes: totalMem}

	p.mu.Lock()
	p.cache[clusterID] = snap
	p.appendSampleLocked(clusterID+"|cluster|||", snap.cluster)
	for nodeName, s := range snap.nodes {
		p.appendSampleLocked(clusterID+"|node||"+nodeName+"|", s)
	}
	for podKey, s := range snap.pods {
		parts := strings.SplitN(podKey, "/", 2)
		if len(parts) == 2 {
			p.appendSampleLocked(clusterID+"|pod|"+parts[0]+"|"+parts[1]+"|", s)
		}
	}
	for cKey, s := range snap.containers {
		parts := strings.SplitN(cKey, "/", 3)
		if len(parts) == 3 {
			p.appendSampleLocked(clusterID+"|pod|"+parts[0]+"|"+parts[1]+"|"+parts[2], s)
		}
	}
	p.mu.Unlock()

	return snap, nil
}

func (p *Provider) appendSampleLocked(key string, sample usageSample) {
	ring := append(p.history[key], sample)
	if limit := p.maxHistory; limit > 0 && len(ring) > limit {
		ring = append([]usageSample(nil), ring[len(ring)-limit:]...)
	}
	p.history[key] = ring
}

func historyKey(req types.MetricsQuery) string {
	switch req.Scope {
	case "node":
		return req.ClusterID + "|node||" + req.TargetName + "|"
	case "pod":
		return req.ClusterID + "|pod|" + req.Namespace + "|" + req.TargetName + "|" + req.Container
	default:
		return req.ClusterID + "|cluster|||"
	}
}

func fetchMetricsAPI(ctx context.Context, restCfg *rest.Config, clientset kubernetes.Interface, absPath string) ([]byte, error) {
	if clientset != nil && clientset.Discovery() != nil {
		rc := clientset.Discovery().RESTClient()
		if typedRC, ok := rc.(*rest.RESTClient); rc != nil && (!ok || typedRC != nil) {
			return rc.Get().AbsPath(absPath).DoRaw(ctx)
		}
	}
	if restCfg == nil {
		return nil, errors.New("rest config unavailable for metrics query")
	}
	httpClient, err := rest.HTTPClientFor(restCfg)
	if err != nil {
		return nil, err
	}
	reqURL := strings.TrimRight(restCfg.Host, "/") + absPath
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodGet, reqURL, nil)
	if err != nil {
		return nil, err
	}
	resp, err := httpClient.Do(httpReq)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("metrics API %s returned HTTP %d: %s", absPath, resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return body, nil
}

type metricsMetadata struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace,omitempty"`
}

type metricsUsage struct {
	CPU    string `json:"cpu"`
	Memory string `json:"memory"`
}

type nodeMetricsList struct {
	Items []struct {
		Metadata metricsMetadata `json:"metadata"`
		Usage    metricsUsage    `json:"usage"`
	} `json:"items"`
}

type podMetricsList struct {
	Items []struct {
		Metadata   metricsMetadata `json:"metadata"`
		Containers []struct {
			Name  string       `json:"name"`
			Usage metricsUsage `json:"usage"`
		} `json:"containers"`
	} `json:"items"`
}

func parseCPUCores(raw string) float64 {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0
	}
	q, err := resource.ParseQuantity(raw)
	if err != nil {
		return 0
	}
	return q.AsApproximateFloat64()
}

func parseMemoryBytes(raw string) float64 {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0
	}
	q, err := resource.ParseQuantity(raw)
	if err != nil {
		return 0
	}
	return float64(q.Value())
}

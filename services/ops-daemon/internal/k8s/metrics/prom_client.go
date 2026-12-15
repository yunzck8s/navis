// Package metrics provides Kubernetes cluster, node, and pod CPU/Memory
// time-series metrics via Priority 1 (auto-discovered Prometheus Service Proxy)
// and Priority 2 (metrics-server /apis/metrics.k8s.io/v1beta1 with 50s cache
// TTL and 120-sample rolling in-memory ring history).
package metrics

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
)

const (
	defaultPromRetryDelay   = 200 * time.Millisecond
	defaultPromMaxAttempts  = 2
	defaultPromCacheTTL     = 5 * time.Minute
	defaultPromNegCacheTTL  = 60 * time.Second
	defaultRangeSeconds     = 3600
	defaultStepSeconds      = 30
)

type promEndpoint struct {
	Namespace string
	Service   string
	Port      string
}

type cachedEndpoint struct {
	endpoint  *promEndpoint
	checkedAt time.Time
}

// PromClient discovers in-cluster Prometheus services and executes
// concurrency-limited query_range calls through the K8s API Service Proxy.
type PromClient struct {
	clients    types.ClusterClientProvider
	retryDelay time.Duration

	mu        sync.Mutex
	endpoints map[string]cachedEndpoint
	sems      map[string]chan struct{}
}

// NewPromClient creates a PromClient backed by ClusterClientProvider.
func NewPromClient(clients types.ClusterClientProvider) *PromClient {
	return &PromClient{
		clients:    clients,
		retryDelay: defaultPromRetryDelay,
		endpoints:  make(map[string]cachedEndpoint),
		sems:       make(map[string]chan struct{}),
	}
}

// QueryRange queries Prometheus via K8s API Service Proxy with concurrency=1
// per cluster and up to 2 attempts with backoff on transient failures.
func (p *PromClient) QueryRange(ctx context.Context, req types.MetricsQuery) ([]types.MetricsSeries, bool, error) {
	if p.clients == nil {
		return nil, false, errors.New("cluster client provider is nil")
	}
	if override, ok := p.clusterOverride(req.ClusterID); ok && (override == "none" || override == "metrics-server") {
		return nil, false, nil
	}

	release := p.clients.MarkClusterUsed(req.ClusterID)
	defer release()

	_, clientset, _, err := p.clients.GetClusterConfig(ctx, req.ClusterID)
	if err != nil {
		return nil, false, err
	}

	ep, ok := p.discover(ctx, req.ClusterID, clientset)
	if !ok || ep == nil {
		return nil, false, nil
	}

	sem := p.clusterSem(req.ClusterID)
	select {
	case sem <- struct{}{}:
	case <-ctx.Done():
		return nil, true, ctx.Err()
	}
	defer func() { <-sem }()

	rangeSec := req.RangeSeconds
	if rangeSec <= 0 {
		rangeSec = defaultRangeSeconds
	}
	stepSec := req.StepSeconds
	if stepSec <= 0 {
		stepSec = defaultStepSeconds
	}
	now := time.Now().UTC()
	start := now.Add(-time.Duration(rangeSec) * time.Second)

	metricKind := strings.ToLower(strings.TrimSpace(req.Metric))
	if metricKind == "" {
		metricKind = "both"
	}

	var series []types.MetricsSeries
	if metricKind == "cpu" || metricKind == "both" {
		q := buildPromCPUQuery(req)
		pts, qErr := p.execQueryRange(ctx, clientset, ep, q, start, now, stepSec)
		if qErr != nil {
			return nil, true, qErr
		}
		series = append(series, types.MetricsSeries{
			Name:   "cpu",
			Unit:   "cores",
			Source: "prometheus",
			Points: pts,
		})
	}
	if metricKind == "memory" || metricKind == "both" {
		q := buildPromMemoryQuery(req)
		pts, qErr := p.execQueryRange(ctx, clientset, ep, q, start, now, stepSec)
		if qErr != nil {
			return nil, true, qErr
		}
		series = append(series, types.MetricsSeries{
			Name:   "memory",
			Unit:   "bytes",
			Source: "prometheus",
			Points: pts,
		})
	}
	return series, true, nil
}

func (p *PromClient) clusterSem(clusterID string) chan struct{} {
	p.mu.Lock()
	defer p.mu.Unlock()
	ch, ok := p.sems[clusterID]
	if !ok {
		ch = make(chan struct{}, 1)
		p.sems[clusterID] = ch
	}
	return ch
}

func (p *PromClient) clusterOverride(clusterID string) (string, bool) {
	if prefs, ok := p.clients.GetClusterPrefs(clusterID); ok && strings.TrimSpace(prefs.MetricsOverride) != "" {
		return strings.TrimSpace(prefs.MetricsOverride), true
	}
	if sum, ok := p.clients.GetClusterSummary(clusterID); ok && strings.TrimSpace(sum.MetricsOverride) != "" {
		return strings.TrimSpace(sum.MetricsOverride), true
	}
	return "", false
}

func (p *PromClient) discover(ctx context.Context, clusterID string, clientset kubernetes.Interface) (*promEndpoint, bool) {
	if override, ok := p.clusterOverride(clusterID); ok {
		if ep, valid := parsePromOverride(override); valid {
			return ep, true
		}
	}

	p.mu.Lock()
	if cached, ok := p.endpoints[clusterID]; ok {
		ttl := defaultPromNegCacheTTL
		if cached.endpoint != nil {
			ttl = defaultPromCacheTTL
		}
		if time.Since(cached.checkedAt) < ttl {
			p.mu.Unlock()
			return cached.endpoint, cached.endpoint != nil
		}
	}
	p.mu.Unlock()

	candidates := [][2]string{
		{"monitoring", "prometheus-k8s"},
		{"monitoring", "prometheus-operated"},
		{"monitoring", "kube-prometheus-stack-prometheus"},
		{"monitoring", "prometheus-server"},
		{"prometheus", "prometheus-server"},
		{"prometheus", "prometheus-operated"},
		{"kube-system", "prometheus"},
		{"lens-metrics", "prometheus"},
	}

	var found *promEndpoint
	for _, cand := range candidates {
		svc, err := clientset.CoreV1().Services(cand[0]).Get(ctx, cand[1], metav1.GetOptions{})
		if err != nil {
			continue
		}
		port := selectPromPort(svc)
		if port != "" {
			found = &promEndpoint{
				Namespace: svc.Namespace,
				Service:   svc.Name,
				Port:      port,
			}
			break
		}
	}

	p.mu.Lock()
	p.endpoints[clusterID] = cachedEndpoint{
		endpoint:  found,
		checkedAt: time.Now(),
	}
	p.mu.Unlock()

	return found, found != nil
}

func parsePromOverride(raw string) (*promEndpoint, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" || raw == "none" || raw == "metrics-server" {
		return nil, false
	}
	nsSvc := raw
	port := "9090"
	if idx := strings.LastIndex(raw, ":"); idx > 0 {
		nsSvc = raw[:idx]
		port = raw[idx+1:]
	}
	parts := strings.SplitN(nsSvc, "/", 2)
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return nil, false
	}
	return &promEndpoint{Namespace: parts[0], Service: parts[1], Port: port}, true
}

func selectPromPort(svc *corev1.Service) string {
	if svc == nil || len(svc.Spec.Ports) == 0 {
		return ""
	}
	for _, sp := range svc.Spec.Ports {
		if sp.Port == 9090 || strings.EqualFold(sp.Name, "http") || strings.EqualFold(sp.Name, "web") || strings.EqualFold(sp.Name, "prometheus") {
			if sp.Name != "" {
				return sp.Name
			}
			return strconv.Itoa(int(sp.Port))
		}
	}
	first := svc.Spec.Ports[0]
	if first.Name != "" {
		return first.Name
	}
	return strconv.Itoa(int(first.Port))
}

func (p *PromClient) execQueryRange(
	ctx context.Context,
	clientset kubernetes.Interface,
	ep *promEndpoint,
	promQL string,
	start, end time.Time,
	stepSec int,
) ([]types.MetricsPoint, error) {
	params := map[string]string{
		"query": promQL,
		"start": strconv.FormatInt(start.Unix(), 10),
		"end":   strconv.FormatInt(end.Unix(), 10),
		"step":  strconv.Itoa(stepSec) + "s",
	}

	var lastErr error
	for attempt := 1; attempt <= defaultPromMaxAttempts; attempt++ {
		if attempt > 1 {
			delay := p.retryDelay * time.Duration(attempt-1)
			timer := time.NewTimer(delay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil, ctx.Err()
			case <-timer.C:
			}
		}

		raw, err := p.proxyGetProm(ctx, clientset, ep, "/api/v1/query_range", params)
		if err != nil {
			lastErr = err
			continue
		}
		pts, parseErr := parsePromMatrixResponse(raw)
		if parseErr != nil {
			return nil, parseErr
		}
		return pts, nil
	}
	return nil, lastErr
}

func (p *PromClient) proxyGetProm(
	ctx context.Context,
	clientset kubernetes.Interface,
	ep *promEndpoint,
	path string,
	params map[string]string,
) ([]byte, error) {
	wrapper := clientset.CoreV1().Services(ep.Namespace).ProxyGet("http", ep.Service, ep.Port, path, params)
	if wrapper == nil {
		return nil, errors.New("service proxy returned nil request wrapper")
	}
	raw, err := wrapper.DoRaw(ctx)
	if err != nil {
		return nil, fmt.Errorf("prometheus proxy %s/%s: %w", ep.Namespace, ep.Service, err)
	}
	return raw, nil
}

type promMatrixResp struct {
	Status string `json:"status"`
	Error  string `json:"error,omitempty"`
	Data   struct {
		ResultType string `json:"resultType"`
		Result     []struct {
			Metric map[string]string `json:"metric"`
			Values [][]any           `json:"values"`
		} `json:"result"`
	} `json:"data"`
}

func parsePromMatrixResponse(raw []byte) ([]types.MetricsPoint, error) {
	var resp promMatrixResp
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil, fmt.Errorf("decode prometheus response: %w", err)
	}
	if resp.Status != "success" {
		return nil, fmt.Errorf("prometheus error: %s", resp.Error)
	}
	if len(resp.Data.Result) == 0 {
		return []types.MetricsPoint{}, nil
	}
	values := resp.Data.Result[0].Values
	pts := make([]types.MetricsPoint, 0, len(values))
	for _, pair := range values {
		if len(pair) != 2 {
			continue
		}
		tsFloat, ok := pair[0].(float64)
		if !ok {
			continue
		}
		valStr, ok := pair[1].(string)
		if !ok {
			continue
		}
		v, err := strconv.ParseFloat(valStr, 64)
		if err != nil {
			continue
		}
		pts = append(pts, types.MetricsPoint{
			TimestampMs: int64(tsFloat * 1000),
			Value:       v,
		})
	}
	return pts, nil
}

func buildPromCPUQuery(req types.MetricsQuery) string {
	switch req.Scope {
	case "node":
		return fmt.Sprintf(`sum(rate(container_cpu_usage_seconds_total{node=%q,container!=""}[2m]))`, req.TargetName)
	case "pod":
		if req.Container != "" {
			return fmt.Sprintf(`sum(rate(container_cpu_usage_seconds_total{namespace=%q,pod=%q,container=%q}[2m]))`, req.Namespace, req.TargetName, req.Container)
		}
		return fmt.Sprintf(`sum(rate(container_cpu_usage_seconds_total{namespace=%q,pod=%q,container!=""}[2m]))`, req.Namespace, req.TargetName)
	default:
		return `sum(rate(container_cpu_usage_seconds_total{container!="",image!=""}[2m]))`
	}
}

func buildPromMemoryQuery(req types.MetricsQuery) string {
	switch req.Scope {
	case "node":
		return fmt.Sprintf(`sum(container_memory_working_set_bytes{node=%q,container!=""})`, req.TargetName)
	case "pod":
		if req.Container != "" {
			return fmt.Sprintf(`sum(container_memory_working_set_bytes{namespace=%q,pod=%q,container=%q})`, req.Namespace, req.TargetName, req.Container)
		}
		return fmt.Sprintf(`sum(container_memory_working_set_bytes{namespace=%q,pod=%q,container!=""})`, req.Namespace, req.TargetName)
	default:
		return `sum(container_memory_working_set_bytes{container!="",image!=""})`
	}
}

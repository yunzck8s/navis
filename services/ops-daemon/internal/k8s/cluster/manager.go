package cluster

import (
	"context"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/rand/v2"
	"net"
	"net/url"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/sync/semaphore"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/version"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/kubeconfig"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

// Compile-time assertion that *Manager implements types.ClusterClientProvider.
var _ types.ClusterClientProvider = (*Manager)(nil)

const (
	defaultHealthProbeInterval = 30 * time.Second
	defaultProbeTimeout        = 10 * time.Second
	defaultBackoffBase         = 1 * time.Second
	defaultBackoffMax          = 300 * time.Second
	defaultCoalesceWindow      = 5 * time.Second
)

// Options configures ClusterManager connection, health probing, backoff, and TLS.
type Options struct {
	HealthProbeInterval time.Duration
	ProbeTimeout        time.Duration
	BackoffBase         time.Duration
	BackoffMax          time.Duration
	CoalesceWindow      time.Duration
	ExecTimeout         time.Duration
	ExecCacheDir        string
	MaxConcurrentREST   int64
	ExtraRootCAsPEM     []byte
	CustomCAData        []byte
	CustomCAFiles       []string
}

func (o Options) withDefaults() Options {
	if o.HealthProbeInterval <= 0 {
		o.HealthProbeInterval = defaultHealthProbeInterval
	}
	if o.ProbeTimeout <= 0 {
		o.ProbeTimeout = defaultProbeTimeout
	}
	if o.BackoffBase <= 0 {
		o.BackoffBase = defaultBackoffBase
	}
	if o.BackoffMax <= 0 {
		o.BackoffMax = defaultBackoffMax
	}
	if o.CoalesceWindow <= 0 {
		o.CoalesceWindow = defaultCoalesceWindow
	}
	if o.ExecTimeout <= 0 {
		o.ExecTimeout = DefaultExecTimeout
	}
	if o.MaxConcurrentREST <= 0 {
		o.MaxConcurrentREST = DefaultMaxConcurrentREST
	}
	return o
}

type clusterState struct {
	id string

	// opMu serializes Connect / Disconnect / Reload for this cluster.
	opMu sync.Mutex

	dataMu          sync.RWMutex
	status          types.ClusterStatus
	statusMessage   string
	prefs           store.K8sCluster
	sourceType      string
	restCfg         *rest.Config
	clientset       kubernetes.Interface
	dynClient       dynamic.Interface
	sem             *semaphore.Weighted
	k8sVersion      string
	distribution    string
	nodeCount       int
	lastConnectedAt *time.Time
	backoffAttempts int
	probeCancel     context.CancelFunc
	backoffTimer    *time.Timer

	inUse atomic.Int64

	capMu        sync.Mutex
	capabilities *types.Capabilities
}

// Manager manages per-cluster client-go connections, lazy connect, health
// probing, jittered exponential backoff, and RBAC/overview discovery.
type Manager struct {
	store *store.Store
	kc    *kubeconfig.Manager
	bus   *eventbus.Bus
	opts  Options

	mu       sync.RWMutex
	clusters map[string]*clusterState
	closed   bool
	baseCtx  context.Context
	cancel   context.CancelFunc

	coalesceMu    sync.Mutex
	coalesceTimer *time.Timer
	wg            sync.WaitGroup
}

// NewManager creates a ClusterManager wired to store.Store, kubeconfig.Manager, and EventBus.
func NewManager(st *store.Store, kc *kubeconfig.Manager, bus *eventbus.Bus, opts Options) *Manager {
	ctx, cancel := context.WithCancel(context.Background())
	return &Manager{
		store:    st,
		kc:       kc,
		bus:      bus,
		opts:     opts.withDefaults(),
		clusters: make(map[string]*clusterState),
		baseCtx:  ctx,
		cancel:   cancel,
	}
}

// Start loads initial cluster inventory from kubeconfig/store, subscribes to
// kubeconfig hot-reload notifications, and connects any KeepAlive clusters.
func (m *Manager) Start(ctx context.Context) error {
	m.syncFromInventory(ctx)

	if m.kc != nil {
		m.kc.OnChange(func(added, updated, deleted []string) {
			m.handleKubeconfigChanges(added, updated, deleted)
		})
	}

	// Eagerly connect clusters with KeepAlive enabled.
	m.mu.RLock()
	var keepAliveIDs []string
	for id, st := range m.clusters {
		st.dataMu.RLock()
		ka := st.prefs.KeepAlive
		st.dataMu.RUnlock()
		if ka {
			keepAliveIDs = append(keepAliveIDs, id)
		}
	}
	m.mu.RUnlock()

	for _, id := range keepAliveIDs {
		id := id
		m.wg.Add(1)
		go func() {
			defer m.wg.Done()
			_, _ = m.Connect(m.baseCtx, id)
		}()
	}

	return nil
}

// Close cancels all background probes, backoff timers, and coalesce timers.
func (m *Manager) Close() error {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil
	}
	m.closed = true
	cancel := m.cancel
	states := make([]*clusterState, 0, len(m.clusters))
	for _, st := range m.clusters {
		states = append(states, st)
	}
	m.mu.Unlock()

	m.coalesceMu.Lock()
	if m.coalesceTimer != nil {
		m.coalesceTimer.Stop()
		m.coalesceTimer = nil
	}
	m.coalesceMu.Unlock()

	if cancel != nil {
		cancel()
	}
	for _, st := range states {
		st.dataMu.Lock()
		if st.probeCancel != nil {
			st.probeCancel()
			st.probeCancel = nil
		}
		if st.backoffTimer != nil {
			st.backoffTimer.Stop()
			st.backoffTimer = nil
		}
		st.dataMu.Unlock()
	}

	m.wg.Wait()
	return nil
}

// GetClusterConfig implements types.ClusterClientProvider.
// If the cluster is currently disconnected, it lazily connects on demand.
func (m *Manager) GetClusterConfig(ctx context.Context, clusterID string) (*rest.Config, kubernetes.Interface, dynamic.Interface, error) {
	st := m.ensureState(ctx, clusterID)
	if st == nil {
		return nil, nil, nil, fmt.Errorf("cluster %q not found", clusterID)
	}

	st.dataMu.RLock()
	status := st.status
	msg := st.statusMessage
	cfg := st.restCfg
	cs := st.clientset
	dyn := st.dynClient
	st.dataMu.RUnlock()

	if status == types.ClusterStatusAccessGranted && cfg != nil && cs != nil && dyn != nil {
		return rest.CopyConfig(cfg), cs, dyn, nil
	}

	if status == types.ClusterStatusDisconnected || status == types.ClusterStatusConnecting {
		if _, err := m.ensureConnected(ctx, clusterID); err != nil {
			return nil, nil, nil, err
		}
		st.dataMu.RLock()
		cfg = st.restCfg
		cs = st.clientset
		dyn = st.dynClient
		status = st.status
		msg = st.statusMessage
		st.dataMu.RUnlock()
		if status == types.ClusterStatusAccessGranted && cfg != nil && cs != nil && dyn != nil {
			return rest.CopyConfig(cfg), cs, dyn, nil
		}
		return nil, nil, nil, fmt.Errorf("cluster %q unavailable (%s): %s", clusterID, status, msg)
	}

	return nil, nil, nil, fmt.Errorf("cluster %q is %s: %s", clusterID, status, msg)
}

// GetClusterSummary implements types.ClusterClientProvider.
func (m *Manager) GetClusterSummary(clusterID string) (types.ClusterSummary, bool) {
	st := m.ensureState(context.Background(), clusterID)
	if st == nil {
		return types.ClusterSummary{}, false
	}
	return m.buildSummary(st), true
}

// ListClusterSummaries implements types.ClusterClientProvider.
func (m *Manager) ListClusterSummaries() []types.ClusterSummary {
	m.syncFromInventory(context.Background())

	m.mu.RLock()
	states := make([]*clusterState, 0, len(m.clusters))
	for _, st := range m.clusters {
		states = append(states, st)
	}
	m.mu.RUnlock()

	out := make([]types.ClusterSummary, 0, len(states))
	for _, st := range states {
		out = append(out, m.buildSummary(st))
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Pinned != out[j].Pinned {
			return out[i].Pinned
		}
		if out[i].Name != out[j].Name {
			return out[i].Name < out[j].Name
		}
		return out[i].ID < out[j].ID
	})
	return out
}

// MarkClusterUsed implements types.ClusterClientProvider.
func (m *Manager) MarkClusterUsed(clusterID string) (release func()) {
	st := m.ensureState(context.Background(), clusterID)
	if st == nil {
		return func() {}
	}
	st.inUse.Add(1)
	var once sync.Once
	return func() {
		once.Do(func() {
			st.inUse.Add(-1)
		})
	}
}

// GetClusterPrefs implements types.ClusterClientProvider.
func (m *Manager) GetClusterPrefs(clusterID string) (store.K8sCluster, bool) {
	st := m.ensureState(context.Background(), clusterID)
	if st == nil {
		return store.K8sCluster{}, false
	}
	st.dataMu.RLock()
	defer st.dataMu.RUnlock()
	return st.prefs, true
}

// Connect explicitly connects (or reconnects) a cluster, serializing via its per-cluster mutex.
func (m *Manager) Connect(ctx context.Context, clusterID string) (types.ClusterSummary, error) {
	st := m.ensureState(ctx, clusterID)
	if st == nil {
		return types.ClusterSummary{}, fmt.Errorf("cluster %q not found", clusterID)
	}

	st.opMu.Lock()
	defer st.opMu.Unlock()

	err := m.connectLocked(ctx, st)
	return m.buildSummary(st), err
}

func (m *Manager) ensureConnected(ctx context.Context, clusterID string) (types.ClusterSummary, error) {
	st := m.ensureState(ctx, clusterID)
	if st == nil {
		return types.ClusterSummary{}, fmt.Errorf("cluster %q not found", clusterID)
	}

	st.opMu.Lock()
	defer st.opMu.Unlock()

	st.dataMu.RLock()
	alreadyOK := st.status == types.ClusterStatusAccessGranted && st.clientset != nil
	st.dataMu.RUnlock()
	if alreadyOK {
		return m.buildSummary(st), nil
	}

	err := m.connectLocked(ctx, st)
	return m.buildSummary(st), err
}

// Disconnect closes active health probes/backoff and transitions the cluster to disconnected.
func (m *Manager) Disconnect(ctx context.Context, clusterID string) error {
	st := m.getState(clusterID)
	if st == nil {
		return fmt.Errorf("cluster %q not found", clusterID)
	}

	st.opMu.Lock()
	defer st.opMu.Unlock()

	m.disconnectLocked(st)
	return nil
}

// Reload refreshes cluster kubeconfig/preferences and reconnects if currently active.
func (m *Manager) Reload(ctx context.Context, clusterID string) error {
	st := m.ensureState(ctx, clusterID)
	if st == nil {
		return fmt.Errorf("cluster %q not found", clusterID)
	}

	st.opMu.Lock()
	defer st.opMu.Unlock()

	m.refreshStateMetadataLocked(ctx, st)

	st.dataMu.RLock()
	prevStatus := st.status
	keepAlive := st.prefs.KeepAlive
	st.dataMu.RUnlock()

	st.capMu.Lock()
	st.capabilities = nil
	st.capMu.Unlock()

	if prevStatus == types.ClusterStatusDisconnected && !keepAlive {
		m.emitState(st)
		return nil
	}

	m.stopProbesAndBackoffLocked(st)
	return m.connectLocked(ctx, st)
}

// UpdateClusterPrefs persists preference updates and reloads transport or initiates
// KeepAlive connection if needed.
func (m *Manager) UpdateClusterPrefs(ctx context.Context, clusterID string, patch types.ClusterPrefsUpdate) (types.ClusterSummary, error) {
	if m.store == nil {
		return types.ClusterSummary{}, errors.New("cluster: store not configured")
	}
	updated, err := m.store.UpdateK8sClusterPrefs(ctx, clusterID, patch)
	if err != nil {
		return types.ClusterSummary{}, err
	}

	st := m.ensureState(ctx, clusterID)
	if st == nil {
		return types.ClusterSummary{}, fmt.Errorf("cluster %q not found", clusterID)
	}

	st.opMu.Lock()
	prevPrefs := st.prefs
	st.dataMu.Lock()
	st.prefs = updated
	status := st.status
	st.dataMu.Unlock()

	transportChanged := (patch.InsecureSkipVerify != nil && *patch.InsecureSkipVerify != prevPrefs.InsecureSkipVerify) ||
		(patch.ProxyURL != nil && *patch.ProxyURL != prevPrefs.ProxyURL)
	skipRulesChanged := patch.SkipRulesReview != nil && *patch.SkipRulesReview != prevPrefs.SkipRulesReview
	if skipRulesChanged {
		st.capMu.Lock()
		st.capabilities = nil
		st.capMu.Unlock()
	}

	if transportChanged && status != types.ClusterStatusDisconnected {
		m.stopProbesAndBackoffLocked(st)
		_ = m.connectLocked(ctx, st)
	} else if updated.KeepAlive && status == types.ClusterStatusDisconnected {
		_ = m.connectLocked(ctx, st)
	} else {
		m.emitState(st)
	}
	st.opMu.Unlock()

	return m.buildSummary(st), nil
}

// ReestablishAll coalesces multiple calls within CoalesceWindow (default 5s)
// and reconnects offline/error clusters or re-probes active ones (e.g., on OS resume).
func (m *Manager) ReestablishAll() {
	m.mu.RLock()
	closed := m.closed
	m.mu.RUnlock()
	if closed {
		return
	}

	m.coalesceMu.Lock()
	defer m.coalesceMu.Unlock()

	if m.coalesceTimer != nil {
		m.coalesceTimer.Reset(m.opts.CoalesceWindow)
		return
	}
	m.coalesceTimer = time.AfterFunc(m.opts.CoalesceWindow, func() {
		m.coalesceMu.Lock()
		m.coalesceTimer = nil
		m.coalesceMu.Unlock()

		m.runReestablishAll()
	})
}

func (m *Manager) runReestablishAll() {
	m.mu.RLock()
	if m.closed {
		m.mu.RUnlock()
		return
	}
	states := make([]*clusterState, 0, len(m.clusters))
	for _, st := range m.clusters {
		states = append(states, st)
	}
	m.mu.RUnlock()

	for _, st := range states {
		st.dataMu.RLock()
		status := st.status
		ka := st.prefs.KeepAlive
		st.dataMu.RUnlock()
		inUse := st.inUse.Load() > 0

		shouldReconnect := status == types.ClusterStatusOffline ||
			status == types.ClusterStatusError ||
			status == types.ClusterStatusAccessGranted ||
			((ka || inUse) && status != types.ClusterStatusDisconnected)

		if !shouldReconnect {
			continue
		}

		m.wg.Add(1)
		go func(st *clusterState) {
			defer m.wg.Done()
			st.opMu.Lock()
			defer st.opMu.Unlock()
			st.dataMu.RLock()
			cur := st.status
			st.dataMu.RUnlock()
			if cur == types.ClusterStatusAccessGranted {
				m.probeOnceLocked(m.baseCtx, st)
				return
			}
			_ = m.connectLocked(m.baseCtx, st)
		}(st)
	}
}

func (m *Manager) connectLocked(ctx context.Context, st *clusterState) error {
	m.stopProbesAndBackoffLocked(st)

	m.setStatus(st, types.ClusterStatusConnecting, "connecting to Kubernetes API server")

	loaded, ok := m.kc.GetLoadedCluster(st.id)
	if !ok || loaded.ClientConfig == nil {
		m.setStatus(st, types.ClusterStatusError, "kubeconfig context no longer available")
		return fmt.Errorf("cluster %q kubeconfig not found", st.id)
	}

	st.dataMu.RLock()
	prefs := st.prefs
	st.dataMu.RUnlock()
	if m.store != nil {
		if dbPrefs, err := m.store.GetK8sCluster(ctx, st.id); err == nil {
			prefs = dbPrefs
		}
	}

	baseCfg := rest.CopyConfig(loaded.ClientConfig)
	cfg, err := ConfigureTLSAndProxy(baseCfg, prefs, TransportOptions{
		ExtraRootCAsPEM:   m.opts.ExtraRootCAsPEM,
		CustomCAData:      m.opts.CustomCAData,
		CustomCAFiles:     m.opts.CustomCAFiles,
		MaxConcurrentREST: m.opts.MaxConcurrentREST,
	})
	if err != nil {
		m.setStatus(st, types.ClusterStatusError, err.Error())
		return err
	}
	if err := AttachExecProvider(cfg, st.id, m.opts.ExecTimeout, m.opts.ExecCacheDir); err != nil {
		status := classifyConnectError(err)
		m.setStatus(st, status, err.Error())
		return err
	}
	sem := semaphore.NewWeighted(m.opts.MaxConcurrentREST)
	WrapSemaphore(cfg, sem)

	cs, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		m.setStatus(st, types.ClusterStatusError, fmt.Sprintf("create clientset: %v", err))
		return err
	}
	dyn, err := dynamic.NewForConfig(cfg)
	if err != nil {
		m.setStatus(st, types.ClusterStatusError, fmt.Sprintf("create dynamic client: %v", err))
		return err
	}

	probeCtx, probeCancel := context.WithTimeout(ctx, m.opts.ProbeTimeout)
	defer probeCancel()

	// Verify connectivity & credentials via /version.
	sv, err := fetchServerVersion(probeCtx, cs)
	if err != nil {
		status := classifyConnectError(err)
		m.setStatus(st, status, err.Error())
		if status == types.ClusterStatusOffline {
			m.scheduleBackoffLocked(st)
		}
		return err
	}

	now := time.Now().UTC()
	st.dataMu.Lock()
	st.prefs = prefs
	st.sourceType = loaded.SourceType
	st.restCfg = cfg
	st.clientset = cs
	st.dynClient = dyn
	st.sem = sem
	st.k8sVersion = sv.GitVersion
	st.distribution = detectDistribution(sv.GitVersion, nil)
	st.lastConnectedAt = &now
	st.backoffAttempts = 0
	st.dataMu.Unlock()

	m.setStatus(st, types.ClusterStatusAccessGranted, "connected")
	m.startHealthProbeLocked(st)
	return nil
}

func (m *Manager) disconnectLocked(st *clusterState) {
	m.stopProbesAndBackoffLocked(st)

	st.dataMu.Lock()
	st.restCfg = nil
	st.clientset = nil
	st.dynClient = nil
	st.sem = nil
	st.backoffAttempts = 0
	st.dataMu.Unlock()

	st.capMu.Lock()
	st.capabilities = nil
	st.capMu.Unlock()

	m.setStatus(st, types.ClusterStatusDisconnected, "disconnected")
}

func (m *Manager) stopProbesAndBackoffLocked(st *clusterState) {
	st.dataMu.Lock()
	if st.probeCancel != nil {
		st.probeCancel()
		st.probeCancel = nil
	}
	if st.backoffTimer != nil {
		st.backoffTimer.Stop()
		st.backoffTimer = nil
	}
	st.dataMu.Unlock()
}

func (m *Manager) startHealthProbeLocked(st *clusterState) {
	m.mu.RLock()
	closed := m.closed
	baseCtx := m.baseCtx
	m.mu.RUnlock()
	if closed {
		return
	}

	probeCtx, cancel := context.WithCancel(baseCtx)
	st.dataMu.Lock()
	if st.probeCancel != nil {
		st.probeCancel()
	}
	st.probeCancel = cancel
	st.dataMu.Unlock()

	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		ticker := time.NewTicker(m.opts.HealthProbeInterval)
		defer ticker.Stop()

		for {
			select {
			case <-probeCtx.Done():
				return
			case <-ticker.C:
				if !st.opMu.TryLock() {
					continue
				}
				m.probeOnceLocked(probeCtx, st)
				st.opMu.Unlock()
			}
		}
	}()
}

func (m *Manager) probeOnceLocked(ctx context.Context, st *clusterState) {
	st.dataMu.RLock()
	status := st.status
	cs := st.clientset
	st.dataMu.RUnlock()

	if status != types.ClusterStatusAccessGranted || cs == nil {
		return
	}

	reqCtx, cancel := context.WithTimeout(ctx, m.opts.ProbeTimeout)
	defer cancel()

	sv, err := fetchServerVersion(reqCtx, cs)
	if err == nil {
		if sv != nil && sv.GitVersion != "" {
			st.dataMu.Lock()
			st.k8sVersion = sv.GitVersion
			st.dataMu.Unlock()
		}
		return
	}

	if errors.Is(err, context.Canceled) && m.baseCtx.Err() != nil {
		return
	}

	nextStatus := classifyConnectError(err)
	if nextStatus == types.ClusterStatusError {
		nextStatus = types.ClusterStatusOffline
	}
	m.stopProbesAndBackoffLocked(st)
	st.dataMu.Lock()
	st.clientset = nil
	st.dynClient = nil
	st.restCfg = nil
	st.dataMu.Unlock()

	m.setStatus(st, nextStatus, err.Error())
	if nextStatus == types.ClusterStatusOffline {
		m.scheduleBackoffLocked(st)
	}
}

func (m *Manager) scheduleBackoffLocked(st *clusterState) {
	m.mu.RLock()
	closed := m.closed
	m.mu.RUnlock()
	if closed {
		return
	}

	st.dataMu.Lock()
	attempt := st.backoffAttempts
	st.backoffAttempts++
	delay := computeJitteredBackoff(m.opts.BackoffBase, m.opts.BackoffMax, attempt)
	if st.backoffTimer != nil {
		st.backoffTimer.Stop()
	}
	id := st.id
	st.backoffTimer = time.AfterFunc(delay, func() {
		m.mu.RLock()
		isClosed := m.closed
		m.mu.RUnlock()
		if isClosed {
			return
		}
		_, _ = m.Connect(m.baseCtx, id)
	})
	st.dataMu.Unlock()
}

func computeJitteredBackoff(base, maxDelay time.Duration, attempt int) time.Duration {
	if attempt < 0 {
		attempt = 0
	}
	mult := math.Pow(2, float64(attempt))
	raw := float64(base) * mult
	if raw > float64(maxDelay) || math.IsInf(raw, 0) || math.IsNaN(raw) {
		raw = float64(maxDelay)
	}
	// Apply +/- 20% jitter while clamping at [base, maxDelay].
	jitterFactor := 0.8 + rand.Float64()*0.4
	d := time.Duration(raw * jitterFactor)
	if d < base {
		d = base
	}
	if d > maxDelay {
		d = maxDelay
	}
	return d
}

func classifyConnectError(err error) types.ClusterStatus {
	if err == nil {
		return types.ClusterStatusAccessGranted
	}
	var execErr *ExecAuthError
	if errors.As(err, &execErr) {
		if execErr.TimedOut {
			return types.ClusterStatusOffline
		}
		return types.ClusterStatusAccessDenied
	}
	if apierrors.IsUnauthorized(err) || apierrors.IsForbidden(err) {
		return types.ClusterStatusAccessDenied
	}
	var statusErr *apierrors.StatusError
	if errors.As(err, &statusErr) {
		code := statusErr.ErrStatus.Code
		if code == 401 || code == 403 {
			return types.ClusterStatusAccessDenied
		}
	}

	var netErr net.Error
	var urlErr *url.Error
	var x509Err x509.UnknownAuthorityError
	var x509CertErr x509.CertificateInvalidError
	var x509HostErr x509.HostnameError
	if errors.Is(err, context.DeadlineExceeded) ||
		errors.As(err, &netErr) ||
		errors.As(err, &urlErr) ||
		errors.As(err, &x509Err) ||
		errors.As(err, &x509CertErr) ||
		errors.As(err, &x509HostErr) {
		return types.ClusterStatusOffline
	}

	msg := strings.ToLower(err.Error())
	switch {
	case strings.Contains(msg, "unauthorized") || strings.Contains(msg, "forbidden") || strings.Contains(msg, "401") || strings.Contains(msg, "403"):
		return types.ClusterStatusAccessDenied
	case strings.Contains(msg, "connection refused") || strings.Contains(msg, "timeout") || strings.Contains(msg, "no such host") || strings.Contains(msg, "eof") || strings.Contains(msg, "tls"):
		return types.ClusterStatusOffline
	default:
		return types.ClusterStatusError
	}
}

func (m *Manager) handleKubeconfigChanges(added, updated, deleted []string) {
	ctx := m.baseCtx
	for _, id := range added {
		st := m.ensureState(ctx, id)
		if st != nil {
			m.emitState(st)
			st.dataMu.RLock()
			ka := st.prefs.KeepAlive
			st.dataMu.RUnlock()
			if ka {
				id := id
				m.wg.Add(1)
				go func() {
					defer m.wg.Done()
					_, _ = m.Connect(ctx, id)
				}()
			}
		}
	}
	for _, id := range updated {
		id := id
		m.wg.Add(1)
		go func() {
			defer m.wg.Done()
			_ = m.Reload(ctx, id)
		}()
	}
	for _, id := range deleted {
		if st := m.getState(id); st != nil {
			st.opMu.Lock()
			m.disconnectLocked(st)
			st.opMu.Unlock()

			m.mu.Lock()
			delete(m.clusters, id)
			m.mu.Unlock()
		}
	}
	if len(deleted) > 0 && m.bus != nil {
		m.bus.Publish(eventbus.Event{
			Type: kubeconfig.EventClusterState,
			Payload: map[string]any{
				"type":     "clusters.reloaded",
				"clusters": m.ListClusterSummaries(),
				"deleted":  deleted,
			},
		})
	}
}

func (m *Manager) syncFromInventory(ctx context.Context) {
	if m.kc == nil {
		return
	}
	loaded := m.kc.ListLoadedClusters()
	dbMap := make(map[string]store.K8sCluster)
	if m.store != nil {
		if list, err := m.store.ListK8sClusters(ctx); err == nil {
			for _, item := range list {
				dbMap[item.ID] = item
			}
		}
	}

	m.mu.Lock()
	defer m.mu.Unlock()

	loadedIDs := make(map[string]bool, len(loaded))
	for _, lc := range loaded {
		loadedIDs[lc.ID] = true
		prefs, ok := dbMap[lc.ID]
		if !ok {
			prefs = store.K8sCluster{
				ID:               lc.ID,
				SourceID:         lc.SourceID,
				SourcePath:       lc.SourcePath,
				ContextName:      lc.ContextName,
				Name:             lc.Name,
				ServerURL:        lc.ServerURL,
				DefaultNamespace: lc.DefaultNamespace,
			}
		}
		if st, exists := m.clusters[lc.ID]; exists {
			st.dataMu.Lock()
			st.prefs = prefs
			st.sourceType = lc.SourceType
			st.dataMu.Unlock()
		} else {
			m.clusters[lc.ID] = &clusterState{
				id:         lc.ID,
				status:     types.ClusterStatusDisconnected,
				prefs:      prefs,
				sourceType: lc.SourceType,
			}
		}
	}

	for id, st := range m.clusters {
		if !loadedIDs[id] {
			st.dataMu.Lock()
			if st.probeCancel != nil {
				st.probeCancel()
				st.probeCancel = nil
			}
			if st.backoffTimer != nil {
				st.backoffTimer.Stop()
				st.backoffTimer = nil
			}
			st.dataMu.Unlock()
			delete(m.clusters, id)
		}
	}
}

func (m *Manager) ensureState(ctx context.Context, clusterID string) *clusterState {
	if st := m.getState(clusterID); st != nil {
		return st
	}
	m.syncFromInventory(ctx)
	return m.getState(clusterID)
}

func (m *Manager) getState(clusterID string) *clusterState {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.clusters[clusterID]
}

func (m *Manager) refreshStateMetadataLocked(ctx context.Context, st *clusterState) {
	var loaded kubeconfig.LoadedCluster
	var hasLoaded bool
	if m.kc != nil {
		loaded, hasLoaded = m.kc.GetLoadedCluster(st.id)
	}
	var dbPrefs store.K8sCluster
	var hasDB bool
	if m.store != nil {
		if c, err := m.store.GetK8sCluster(ctx, st.id); err == nil {
			dbPrefs = c
			hasDB = true
		}
	}

	st.dataMu.Lock()
	if hasDB {
		st.prefs = dbPrefs
	} else if hasLoaded {
		st.prefs.SourceID = loaded.SourceID
		st.prefs.SourcePath = loaded.SourcePath
		st.prefs.ContextName = loaded.ContextName
		st.prefs.Name = loaded.Name
		st.prefs.ServerURL = loaded.ServerURL
		if st.prefs.DefaultNamespace == "" {
			st.prefs.DefaultNamespace = loaded.DefaultNamespace
		}
	}
	if hasLoaded {
		st.sourceType = loaded.SourceType
	}
	st.dataMu.Unlock()
}

func (m *Manager) updateClusterRuntimeInfo(clusterID, k8sVersion, distribution string, nodeCount int) {
	st := m.getState(clusterID)
	if st == nil {
		return
	}
	st.dataMu.Lock()
	if k8sVersion != "" {
		st.k8sVersion = k8sVersion
	}
	if distribution != "" {
		st.distribution = distribution
	}
	st.nodeCount = nodeCount
	st.dataMu.Unlock()
}

func (m *Manager) setStatus(st *clusterState, status types.ClusterStatus, msg string) {
	st.dataMu.Lock()
	changed := st.status != status || st.statusMessage != msg
	st.status = status
	st.statusMessage = msg
	st.dataMu.Unlock()

	if changed {
		m.emitState(st)
	}
}

func (m *Manager) emitState(st *clusterState) {
	if m.bus == nil {
		return
	}
	summary := m.buildSummary(st)
	m.bus.Publish(eventbus.Event{
		Type:    kubeconfig.EventClusterState,
		Payload: summary,
	})
}

func fetchServerVersion(ctx context.Context, cs kubernetes.Interface) (*version.Info, error) {
	if rc := cs.Discovery().RESTClient(); rc != nil {
		raw, err := rc.Get().AbsPath("/version").MaxRetries(0).DoRaw(ctx)
		if err != nil {
			return nil, err
		}
		var sv version.Info
		if err := json.Unmarshal(raw, &sv); err != nil {
			return nil, err
		}
		return &sv, nil
	}
	return cs.Discovery().ServerVersion()
}

func (m *Manager) buildSummary(st *clusterState) types.ClusterSummary {
	st.dataMu.RLock()
	defer st.dataMu.RUnlock()

	prefs := st.prefs
	accNS := prefs.AccessibleNamespaces
	if accNS == nil {
		accNS = []string{}
	}
	labels := prefs.CustomLabels
	if labels == nil {
		labels = map[string]string{}
	}
	var createdPtr, updatedPtr *time.Time
	if !prefs.CreatedAt.IsZero() {
		t := prefs.CreatedAt
		createdPtr = &t
	}
	if !prefs.UpdatedAt.IsZero() {
		t := prefs.UpdatedAt
		updatedPtr = &t
	}

	return types.ClusterSummary{
		ID:                   st.id,
		Name:                 prefs.Name,
		Alias:                prefs.Alias,
		SourceID:             prefs.SourceID,
		SourcePath:           prefs.SourcePath,
		SourceType:           st.sourceType,
		ContextName:          prefs.ContextName,
		ServerURL:            prefs.ServerURL,
		Status:               st.status,
		StatusMessage:        st.statusMessage,
		K8sVersion:           st.k8sVersion,
		Distribution:         st.distribution,
		NodeCount:            st.nodeCount,
		Pinned:               prefs.Pinned,
		KeepAlive:            prefs.KeepAlive,
		ColorAccent:          prefs.ColorAccent,
		DefaultNamespace:     prefs.DefaultNamespace,
		AccessibleNamespaces: append([]string(nil), accNS...),
		CustomLabels:         labels,
		NodeShellImage:       prefs.NodeShellImage,
		MetricsOverride:      prefs.MetricsOverride,
		SkipRulesReview:      prefs.SkipRulesReview,
		InsecureSkipVerify:   prefs.InsecureSkipVerify,
		ProxyURL:             prefs.ProxyURL,
		LastConnectedAt:      st.lastConnectedAt,
		CreatedAt:            createdPtr,
		UpdatedAt:            updatedPtr,
	}
}

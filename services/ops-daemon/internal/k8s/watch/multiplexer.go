package watch

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	k8swatch "k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/dynamic"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
)

// Compile-time assertion that *Multiplexer implements types.WatchProvider.
var _ types.WatchProvider = (*Multiplexer)(nil)

const (
	defaultListPageSize  int64 = 500
	defaultIdleWatchdog        = 120 * time.Second
	defaultTeardownGrace       = 30 * time.Second
)

// Options configures Multiplexer watch timeouts, teardown grace, and delta batching.
type Options struct {
	ListPageSize    int64
	IdleWatchdog    time.Duration
	TeardownGrace   time.Duration
	BatchWindow     time.Duration
	MaxItemsPerFrame int
	DeltaChannelCap int
}

func (o Options) withDefaults() Options {
	if o.ListPageSize <= 0 {
		o.ListPageSize = defaultListPageSize
	}
	if o.IdleWatchdog <= 0 {
		o.IdleWatchdog = defaultIdleWatchdog
	}
	if o.TeardownGrace <= 0 {
		o.TeardownGrace = defaultTeardownGrace
	}
	if o.BatchWindow <= 0 {
		o.BatchWindow = DefaultBatchWindow
	}
	if o.MaxItemsPerFrame <= 0 {
		o.MaxItemsPerFrame = DefaultMaxItemsPerFrame
	}
	if o.DeltaChannelCap <= 0 {
		o.DeltaChannelCap = DefaultDeltaChannelCap
	}
	return o
}

type streamKey struct {
	clusterID string
	gvr       string
	nsKey     string
}

type subscriber struct {
	id       string
	batcher  *DeltaBatcher
	statusCh chan types.WatchDelta
	outCh    chan types.WatchDelta
	stopCh   chan struct{}
	stopOnce sync.Once
}

func (s *subscriber) close() {
	s.stopOnce.Do(func() {
		close(s.stopCh)
	})
	s.batcher.Close()
}

type streamEntry struct {
	key        streamKey
	gvr        types.GVR
	namespaces []string // [""] for all-namespaces/cluster-scoped, else explicit list

	mu            sync.Mutex
	items         map[string]types.CompactItem // uid -> CompactItem
	rvByNS        map[string]string
	latestRV      string
	lastEventAt   string
	subs          map[string]*subscriber
	teardownTimer *time.Timer
	cancel        context.CancelFunc
	releaseUsed   func()
	releaseCRD    func()
	relistCh      chan struct{}
	initDone      chan struct{}
	initErr       error
	closed        bool
}

// Multiplexer maintains ref-counted dynamic list+watch streams keyed by
// (clusterId, gvr, namespaces) with paginated lists, bookmark watchdogs,
// 410 Gone auto-relists, 30s teardown grace, and per-subscriber DeltaBatchers.
type Multiplexer struct {
	clusters types.ClusterClientProvider
	crds     *CRDRegistry
	opts     Options

	mu      sync.Mutex
	streams map[streamKey]*streamEntry
	closed  bool
	wg      sync.WaitGroup
}

// NewMultiplexer creates a WatchProvider Multiplexer.
func NewMultiplexer(clusters types.ClusterClientProvider, crds *CRDRegistry, opts Options) *Multiplexer {
	return &Multiplexer{
		clusters: clusters,
		crds:     crds,
		opts:     opts.withDefaults(),
		streams:  make(map[streamKey]*streamEntry),
	}
}

// Subscribe implements types.WatchProvider.
func (m *Multiplexer) Subscribe(
	ctx context.Context,
	clusterID string,
	gvr types.GVR,
	namespaces []string,
) (subID string, snapshot []types.CompactItem, rv string, deltaCh <-chan types.WatchDelta, unsub func(), err error) {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return "", nil, "", nil, nil, fmt.Errorf("watch multiplexer is closed")
	}
	normNS, nsKey := normalizeNamespaces(gvr, namespaces)
	key := streamKey{clusterID: clusterID, gvr: gvr.String(), nsKey: nsKey}

	entry, exists := m.streams[key]
	var createdNew bool
	if !exists {
		entry = &streamEntry{
			key:        key,
			gvr:        gvr,
			namespaces: normNS,
			items:      make(map[string]types.CompactItem),
			rvByNS:     make(map[string]string),
			subs:       make(map[string]*subscriber),
			relistCh:   make(chan struct{}, 1),
			initDone:   make(chan struct{}),
		}
		m.streams[key] = entry
		createdNew = true
	} else {
		entry.mu.Lock()
		if entry.teardownTimer != nil {
			entry.teardownTimer.Stop()
			entry.teardownTimer = nil
		}
		entry.mu.Unlock()
	}
	m.mu.Unlock()

	if createdNew {
		initErr := m.startStreamEntry(ctx, entry)
		entry.initErr = initErr
		if initErr != nil {
			m.mu.Lock()
			if cur, ok := m.streams[key]; ok && cur == entry {
				delete(m.streams, key)
			}
			m.mu.Unlock()
			m.shutdownEntry(entry, "init_failed")
		}
		close(entry.initDone)
		if initErr != nil {
			return "", nil, "", nil, nil, initErr
		}
	} else {
		select {
		case <-entry.initDone:
		case <-ctx.Done():
			return "", nil, "", nil, nil, ctx.Err()
		}
		if entry.initErr != nil {
			return "", nil, "", nil, nil, entry.initErr
		}
	}

	subID = newSubID()
	batcher := NewDeltaBatcher(BatcherOptions{
		Window:           m.opts.BatchWindow,
		MaxItemsPerFrame: m.opts.MaxItemsPerFrame,
		ChannelCap:       m.opts.DeltaChannelCap,
	})
	statusCh := make(chan types.WatchDelta, 16)
	outCh := make(chan types.WatchDelta, m.opts.DeltaChannelCap+16)
	stopCh := make(chan struct{})
	sub := &subscriber{
		id:       subID,
		batcher:  batcher,
		statusCh: statusCh,
		outCh:    outCh,
		stopCh:   stopCh,
	}
	go forwardSubscriberDeltas(batcher.Channel(), statusCh, outCh, stopCh)

	entry.mu.Lock()
	if entry.closed {
		entry.mu.Unlock()
		sub.close()
		return "", nil, "", nil, nil, fmt.Errorf("watch stream closed concurrently")
	}
	if entry.teardownTimer != nil {
		entry.teardownTimer.Stop()
		entry.teardownTimer = nil
	}
	entry.subs[subID] = sub
	snapshot = snapshotItemsLocked(entry.items)
	rv = entry.latestRV
	entry.mu.Unlock()

	var once sync.Once
	unsub = func() {
		once.Do(func() {
			m.unsubscribe(entry, subID)
		})
	}
	return subID, snapshot, rv, outCh, unsub, nil
}

func forwardSubscriberDeltas(
	batchCh <-chan types.WatchDelta,
	statusCh <-chan types.WatchDelta,
	outCh chan<- types.WatchDelta,
	stopCh <-chan struct{},
) {
	defer close(outCh)
	for {
		select {
		case <-stopCh:
			return
		case delta, ok := <-batchCh:
			if !ok {
				return
			}
			select {
			case outCh <- delta:
			case <-stopCh:
				return
			}
		case st := <-statusCh:
			select {
			case outCh <- st:
			case <-stopCh:
				return
			default:
			}
		}
	}
}

// LookupGVRNamespaced reports whether a CRD GVR is namespaced according to CRDRegistry.
func (m *Multiplexer) LookupGVRNamespaced(clusterID string, gvr types.GVR) (bool, bool) {
	if m.crds == nil {
		return false, false
	}
	desc, ok := m.crds.LookupCRD(clusterID, gvr)
	if !ok {
		return false, false
	}
	return strings.EqualFold(desc.Scope, "Namespaced"), true
}

// ListResources implements types.WatchProvider with paginated List (Limit: 500)
// and CompactItem projection.
func (m *Multiplexer) ListResources(ctx context.Context, clusterID string, gvr types.GVR, namespaces []string) ([]types.CompactItem, error) {
	return m.ListResourcesWithOptions(ctx, clusterID, gvr, namespaces, "", "")
}

// ListResourcesWithOptions performs a paginated List with optional server-side
// fieldSelector and labelSelector filters and CompactItem projection.
func (m *Multiplexer) ListResourcesWithOptions(
	ctx context.Context,
	clusterID string,
	gvr types.GVR,
	namespaces []string,
	fieldSelector string,
	labelSelector string,
) ([]types.CompactItem, error) {
	if m.clusters == nil {
		return nil, fmt.Errorf("cluster provider not configured")
	}
	release := m.clusters.MarkClusterUsed(clusterID)
	defer release()

	_, _, dyn, err := m.clusters.GetClusterConfig(ctx, clusterID)
	if err != nil {
		return nil, err
	}

	normNS, _ := normalizeNamespaces(gvr, namespaces)
	var printerCols []types.PrinterColumn
	if m.crds != nil {
		printerCols = m.crds.LookupPrinterColumns(clusterID, gvr)
	}

	dynGVR := gvr.GroupVersionResource()
	byUID := make(map[string]types.CompactItem)
	for _, ns := range normNS {
		items, _, err := paginatedListWithSelectors(ctx, dyn, dynGVR, ns, m.opts.ListPageSize, fieldSelector, labelSelector)
		if err != nil {
			return nil, err
		}
		for i := range items {
			ci := ProjectCompactItem(&items[i], gvr, printerCols)
			byUID[ci.UID] = ci
		}
	}
	return snapshotItemsLocked(byUID), nil
}

// GetResource implements types.WatchProvider.
func (m *Multiplexer) GetResource(ctx context.Context, clusterID string, gvr types.GVR, namespace, name string) (*unstructured.Unstructured, error) {
	if m.clusters == nil {
		return nil, fmt.Errorf("cluster provider not configured")
	}
	release := m.clusters.MarkClusterUsed(clusterID)
	defer release()

	_, _, dyn, err := m.clusters.GetClusterConfig(ctx, clusterID)
	if err != nil {
		return nil, err
	}

	dynGVR := gvr.GroupVersionResource()
	if namespace != "" {
		return dyn.Resource(dynGVR).Namespace(namespace).Get(ctx, name, metav1.GetOptions{})
	}
	return dyn.Resource(dynGVR).Get(ctx, name, metav1.GetOptions{})
}

// ActiveStreamCount returns the number of currently active (or grace-warm) ref-counted streams.
func (m *Multiplexer) ActiveStreamCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.streams)
}

// StopCluster immediately tears down all watch streams for clusterID.
func (m *Multiplexer) StopCluster(clusterID string) {
	m.mu.Lock()
	var victims []*streamEntry
	for k, e := range m.streams {
		if k.clusterID == clusterID {
			victims = append(victims, e)
			delete(m.streams, k)
		}
	}
	m.mu.Unlock()

	for _, e := range victims {
		m.shutdownEntry(e, "cluster_stopped")
	}
}

// ReestablishAll signals all active watch streams to relist and re-establish watches.
func (m *Multiplexer) ReestablishAll() {
	m.mu.Lock()
	entries := make([]*streamEntry, 0, len(m.streams))
	for _, e := range m.streams {
		entries = append(entries, e)
	}
	m.mu.Unlock()

	for _, e := range entries {
		select {
		case e.relistCh <- struct{}{}:
		default:
		}
	}
}

// Close shuts down all active streams and waits for background watch goroutines.
func (m *Multiplexer) Close() error {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil
	}
	m.closed = true
	entries := make([]*streamEntry, 0, len(m.streams))
	for _, e := range m.streams {
		entries = append(entries, e)
	}
	m.streams = make(map[streamKey]*streamEntry)
	m.mu.Unlock()

	for _, e := range entries {
		m.shutdownEntry(e, "multiplexer_closed")
	}
	m.wg.Wait()
	return nil
}

func (m *Multiplexer) startStreamEntry(ctx context.Context, entry *streamEntry) error {
	if m.clusters == nil {
		return fmt.Errorf("cluster provider not configured")
	}
	releaseUsed := m.clusters.MarkClusterUsed(entry.key.clusterID)
	var releaseCRD func()
	if m.crds != nil {
		releaseCRD = m.crds.MarkClusterInUse(entry.key.clusterID)
	}

	_, _, dyn, err := m.clusters.GetClusterConfig(ctx, entry.key.clusterID)
	if err != nil {
		if releaseCRD != nil {
			releaseCRD()
		}
		releaseUsed()
		return err
	}

	var printerCols []types.PrinterColumn
	if m.crds != nil {
		printerCols = m.crds.LookupPrinterColumns(entry.key.clusterID, entry.gvr)
	}

	dynGVR := entry.gvr.GroupVersionResource()
	initialItems := make(map[string]types.CompactItem)
	rvByNS := make(map[string]string, len(entry.namespaces))
	var latestRV string

	for _, ns := range entry.namespaces {
		items, rv, listErr := paginatedList(ctx, dyn, dynGVR, ns, m.opts.ListPageSize)
		if listErr != nil {
			if releaseCRD != nil {
				releaseCRD()
			}
			releaseUsed()
			return listErr
		}
		rvByNS[ns] = rv
		if rv != "" {
			latestRV = rv
		}
		for i := range items {
			ci := ProjectCompactItem(&items[i], entry.gvr, printerCols)
			initialItems[ci.UID] = ci
		}
	}

	runCtx, cancel := context.WithCancel(context.Background())
	entry.mu.Lock()
	if entry.closed {
		entry.mu.Unlock()
		cancel()
		if releaseCRD != nil {
			releaseCRD()
		}
		releaseUsed()
		return fmt.Errorf("watch stream closed during initialization")
	}
	entry.items = initialItems
	entry.rvByNS = rvByNS
	entry.latestRV = latestRV
	entry.lastEventAt = time.Now().UTC().Format(time.RFC3339)
	entry.cancel = cancel
	entry.releaseUsed = releaseUsed
	entry.releaseCRD = releaseCRD
	entry.mu.Unlock()

	for _, ns := range entry.namespaces {
		m.wg.Add(1)
		go m.watchLoop(runCtx, entry, ns)
	}
	return nil
}

func (m *Multiplexer) unsubscribe(entry *streamEntry, subID string) {
	entry.mu.Lock()
	sub, ok := entry.subs[subID]
	if ok {
		delete(entry.subs, subID)
	}
	remaining := len(entry.subs)
	closed := entry.closed
	if !closed && remaining == 0 && entry.teardownTimer == nil {
		entry.teardownTimer = time.AfterFunc(m.opts.TeardownGrace, func() {
			m.teardownIfEmpty(entry)
		})
	}
	entry.mu.Unlock()

	if ok && sub != nil {
		sub.close()
	}
}

func (m *Multiplexer) teardownIfEmpty(entry *streamEntry) {
	m.mu.Lock()
	entry.mu.Lock()
	if entry.closed || len(entry.subs) > 0 {
		entry.teardownTimer = nil
		entry.mu.Unlock()
		m.mu.Unlock()
		return
	}
	entry.teardownTimer = nil
	if cur, ok := m.streams[entry.key]; ok && cur == entry {
		delete(m.streams, entry.key)
	}
	entry.mu.Unlock()
	m.mu.Unlock()

	m.shutdownEntry(entry, "teardown")
}

func (m *Multiplexer) shutdownEntry(entry *streamEntry, _ string) {
	entry.mu.Lock()
	if entry.closed {
		entry.mu.Unlock()
		return
	}
	entry.closed = true
	if entry.teardownTimer != nil {
		entry.teardownTimer.Stop()
		entry.teardownTimer = nil
	}
	cancel := entry.cancel
	releaseUsed := entry.releaseUsed
	releaseCRD := entry.releaseCRD
	subs := make([]*subscriber, 0, len(entry.subs))
	for _, s := range entry.subs {
		subs = append(subs, s)
	}
	entry.subs = make(map[string]*subscriber)
	entry.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	for _, s := range subs {
		s.close()
	}
	if releaseCRD != nil {
		releaseCRD()
	}
	if releaseUsed != nil {
		releaseUsed()
	}
}

func (m *Multiplexer) emitWatchStatus(entry *streamEntry, state string, attempt int, reason string) {
	entry.mu.Lock()
	lastEventAt := entry.lastEventAt
	subs := make([]*subscriber, 0, len(entry.subs))
	for _, s := range entry.subs {
		subs = append(subs, s)
	}
	entry.mu.Unlock()

	if state == "live" && lastEventAt == "" {
		lastEventAt = time.Now().UTC().Format(time.RFC3339)
	}

	frame := types.WatchDelta{
		WatchState:  state,
		Attempt:     attempt,
		Reason:      reason,
		LastEventAt: lastEventAt,
	}
	for _, s := range subs {
		select {
		case s.statusCh <- frame:
		default:
		}
	}
}

func (m *Multiplexer) watchLoop(ctx context.Context, entry *streamEntry, ns string) {
	defer m.wg.Done()
	dynGVR := entry.gvr.GroupVersionResource()
	attempt := 0
	degraded := false

	for {
		if ctx.Err() != nil {
			return
		}

		// Drain any pending explicit relist signal.
		forceRelist := false
		select {
		case <-entry.relistCh:
			forceRelist = true
		default:
		}

		_, _, dyn, err := m.clusters.GetClusterConfig(ctx, entry.key.clusterID)
		if err != nil {
			attempt++
			state := "reconnecting"
			if attempt >= 3 {
				state = "degraded"
				degraded = true
			}
			m.emitWatchStatus(entry, state, attempt, err.Error())
			select {
			case <-ctx.Done():
				return
			case <-time.After(1 * time.Second):
				continue
			}
		}

		entry.mu.Lock()
		rv := entry.rvByNS[ns]
		entry.mu.Unlock()

		if forceRelist || rv == "" {
			if relistErr := m.relistScope(ctx, dyn, entry, ns, "relist"); relistErr != nil {
				attempt++
				state := "reconnecting"
				if attempt >= 3 {
					state = "degraded"
					degraded = true
				}
				m.emitWatchStatus(entry, state, attempt, relistErr.Error())
				select {
				case <-ctx.Done():
					return
				case <-time.After(500 * time.Millisecond):
					continue
				}
			}
			entry.mu.Lock()
			rv = entry.rvByNS[ns]
			entry.mu.Unlock()
		}

		ri := resourceClient(dyn, dynGVR, ns)
		w, wErr := ri.Watch(ctx, metav1.ListOptions{
			ResourceVersion:     rv,
			AllowWatchBookmarks: true,
		})
		if wErr != nil {
			if apierrors.IsResourceExpired(wErr) {
				_ = m.relistScope(ctx, dyn, entry, ns, "410_gone")
				continue
			}
			attempt++
			state := "reconnecting"
			if attempt >= 3 {
				state = "degraded"
				degraded = true
			}
			m.emitWatchStatus(entry, state, attempt, wErr.Error())
			select {
			case <-ctx.Done():
				return
			case <-time.After(500 * time.Millisecond):
				continue
			}
		}

		if attempt > 0 || degraded {
			attempt = 0
			degraded = false
			m.emitWatchStatus(entry, "live", 0, "")
		}

		needRelist, relistReason := m.consumeWatch(ctx, entry, ns, w)
		w.Stop()
		if needRelist && ctx.Err() == nil {
			if relistErr := m.relistScope(ctx, dyn, entry, ns, relistReason); relistErr != nil {
				attempt++
				state := "reconnecting"
				if attempt >= 3 {
					state = "degraded"
					degraded = true
				}
				m.emitWatchStatus(entry, state, attempt, relistErr.Error())
			} else if attempt > 0 || degraded {
				attempt = 0
				degraded = false
				m.emitWatchStatus(entry, "live", 0, "")
			}
		}
	}
}

func (m *Multiplexer) consumeWatch(
	ctx context.Context,
	entry *streamEntry,
	ns string,
	w k8swatch.Interface,
) (needRelist bool, reason string) {
	idle := time.NewTimer(m.opts.IdleWatchdog)
	defer idle.Stop()

	for {
		select {
		case <-ctx.Done():
			return false, ""
		case <-entry.relistCh:
			return true, "relist"
		case <-idle.C:
			// 120s idle watchdog expired without any event or bookmark -> reconnect watch.
			return false, ""
		case ev, ok := <-w.ResultChan():
			if !ok {
				return false, ""
			}
			if !idle.Stop() {
				select {
				case <-idle.C:
				default:
				}
			}
			idle.Reset(m.opts.IdleWatchdog)

			switch ev.Type {
			case k8swatch.Bookmark:
				nowTS := time.Now().UTC().Format(time.RFC3339)
				entry.mu.Lock()
				if u, ok := ev.Object.(*unstructured.Unstructured); ok && u.GetResourceVersion() != "" {
					entry.rvByNS[ns] = u.GetResourceVersion()
					entry.latestRV = u.GetResourceVersion()
				}
				entry.lastEventAt = nowTS
				entry.mu.Unlock()
			case k8swatch.Error:
				if stObj, ok := ev.Object.(*metav1.Status); ok &&
					(stObj.Code == 410 || stObj.Reason == metav1.StatusReasonExpired) {
					return true, "410_gone"
				}
				return true, "watch_error"
			case k8swatch.Added, k8swatch.Modified, k8swatch.Deleted:
				u, ok := ev.Object.(*unstructured.Unstructured)
				if !ok {
					continue
				}
				var printerCols []types.PrinterColumn
				if m.crds != nil {
					printerCols = m.crds.LookupPrinterColumns(entry.key.clusterID, entry.gvr)
				}
				ci := ProjectCompactItem(u, entry.gvr, printerCols)
				itemRV := u.GetResourceVersion()

				entry.mu.Lock()
				if itemRV != "" {
					entry.rvByNS[ns] = itemRV
					entry.latestRV = itemRV
				}
				entry.lastEventAt = time.Now().UTC().Format(time.RFC3339)
				if ev.Type == k8swatch.Deleted {
					delete(entry.items, ci.UID)
				} else {
					entry.items[ci.UID] = ci
				}
				subs := make([]*subscriber, 0, len(entry.subs))
				for _, s := range entry.subs {
					subs = append(subs, s)
				}
				entry.mu.Unlock()

				for _, s := range subs {
					switch ev.Type {
					case k8swatch.Added:
						s.batcher.EnqueueAdded(ci)
					case k8swatch.Modified:
						s.batcher.EnqueueModified(ci)
					case k8swatch.Deleted:
						s.batcher.EnqueueDeleted(ci.UID)
					}
				}
			}
		}
	}
}

func (m *Multiplexer) relistScope(
	ctx context.Context,
	dyn dynamic.Interface,
	entry *streamEntry,
	ns string,
	reason string,
) error {
	items, rv, err := paginatedList(ctx, dyn, entry.gvr.GroupVersionResource(), ns, m.opts.ListPageSize)
	if err != nil {
		return err
	}

	var printerCols []types.PrinterColumn
	if m.crds != nil {
		printerCols = m.crds.LookupPrinterColumns(entry.key.clusterID, entry.gvr)
	}

	entry.mu.Lock()
	if ns == "" {
		entry.items = make(map[string]types.CompactItem, len(items))
	} else {
		for uid, existing := range entry.items {
			if existing.Namespace == ns {
				delete(entry.items, uid)
			}
		}
	}
	for i := range items {
		ci := ProjectCompactItem(&items[i], entry.gvr, printerCols)
		entry.items[ci.UID] = ci
	}
	entry.rvByNS[ns] = rv
	if rv != "" {
		entry.latestRV = rv
	}
	entry.lastEventAt = time.Now().UTC().Format(time.RFC3339)
	subs := make([]*subscriber, 0, len(entry.subs))
	for _, s := range entry.subs {
		subs = append(subs, s)
	}
	entry.mu.Unlock()

	if reason == "" {
		reason = "relist"
	}
	for _, s := range subs {
		s.batcher.EmitRelistRequired(reason)
	}
	return nil
}

func paginatedList(
	ctx context.Context,
	dyn dynamic.Interface,
	gvr schema.GroupVersionResource,
	ns string,
	pageSize int64,
) ([]unstructured.Unstructured, string, error) {
	return paginatedListWithSelectors(ctx, dyn, gvr, ns, pageSize, "", "")
}

func paginatedListWithSelectors(
	ctx context.Context,
	dyn dynamic.Interface,
	gvr schema.GroupVersionResource,
	ns string,
	pageSize int64,
	fieldSelector string,
	labelSelector string,
) ([]unstructured.Unstructured, string, error) {
	if pageSize <= 0 {
		pageSize = defaultListPageSize
	}
	ri := resourceClient(dyn, gvr, ns)
	var all []unstructured.Unstructured
	var cont string
	var rv string
	for {
		list, err := ri.List(ctx, metav1.ListOptions{
			Limit:         pageSize,
			Continue:      cont,
			FieldSelector: fieldSelector,
			LabelSelector: labelSelector,
		})
		if err != nil {
			return nil, "", err
		}
		all = append(all, list.Items...)
		rv = list.GetResourceVersion()
		cont = list.GetContinue()
		if cont == "" {
			break
		}
	}
	return all, rv, nil
}

func resourceClient(dyn dynamic.Interface, gvr schema.GroupVersionResource, ns string) dynamic.ResourceInterface {
	if ns != "" {
		return dyn.Resource(gvr).Namespace(ns)
	}
	return dyn.Resource(gvr)
}

func normalizeNamespaces(gvr types.GVR, namespaces []string) ([]string, string) {
	if !gvr.Namespaced && len(namespaces) == 0 {
		return []string{""}, ""
	}
	seen := make(map[string]bool)
	var clean []string
	for _, ns := range namespaces {
		ns = strings.TrimSpace(ns)
		if ns == "" || ns == "*" {
			return []string{""}, ""
		}
		if !seen[ns] {
			seen[ns] = true
			clean = append(clean, ns)
		}
	}
	if len(clean) == 0 {
		return []string{""}, ""
	}
	sort.Strings(clean)
	return clean, strings.Join(clean, ",")
}

func snapshotItemsLocked(items map[string]types.CompactItem) []types.CompactItem {
	out := make([]types.CompactItem, 0, len(items))
	for _, it := range items {
		out = append(out, it)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Namespace != out[j].Namespace {
			return out[i].Namespace < out[j].Namespace
		}
		if out[i].Name != out[j].Name {
			return out[i].Name < out[j].Name
		}
		return out[i].UID < out[j].UID
	})
	return out
}

func newSubID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return "sub-" + hex.EncodeToString(b[:])
}

// ProjectCompactItem projects an unstructured Kubernetes resource into a
// lightweight types.CompactItem covering all 12 core built-in types (masking
// Secret .data values) as well as generic CRDs with additionalPrinterColumns.
func ProjectCompactItem(u *unstructured.Unstructured, gvr types.GVR, printerColumns []types.PrinterColumn) types.CompactItem {
	if u == nil {
		return types.CompactItem{}
	}
	labels := u.GetLabels()
	if labels == nil {
		labels = map[string]string{}
	}
	annotations := u.GetAnnotations()
	if annotations == nil {
		annotations = map[string]string{}
	}
	uid := string(u.GetUID())
	if uid == "" {
		uid = u.GetNamespace() + "/" + u.GetName()
	}

	item := types.CompactItem{
		UID:               uid,
		Name:              u.GetName(),
		Namespace:         u.GetNamespace(),
		Kind:              u.GetKind(),
		APIVersion:        u.GetAPIVersion(),
		GVR:               gvr.String(),
		ResourceVersion:   u.GetResourceVersion(),
		CreationTimestamp: u.GetCreationTimestamp().Time.UTC().Format(time.RFC3339),
		Labels:            labels,
		Annotations:       annotations,
		Summary:           make(map[string]any),
		Warnings:          []string{},
	}

	switch gvr.String() {
	case "v1/nodes":
		projectNode(u.Object, &item)
	case "v1/namespaces":
		projectNamespace(u.Object, &item)
	case "v1/events", "events.k8s.io/v1/events":
		projectEvent(u.Object, &item)
	case "v1/pods":
		projectPod(u.Object, &item)
	case "apps/v1/deployments":
		projectDeployment(u.Object, &item)
	case "apps/v1/statefulsets":
		projectStatefulSet(u.Object, &item)
	case "apps/v1/daemonsets":
		projectDaemonSet(u.Object, &item)
	case "batch/v1/jobs":
		projectJob(u.Object, &item)
	case "batch/v1/cronjobs":
		projectCronJob(u.Object, &item)
	case "apps/v1/replicasets":
		projectReplicaSet(u.Object, &item)
	case "autoscaling/v2/horizontalpodautoscalers", "autoscaling/v1/horizontalpodautoscalers":
		projectHPA(u.Object, &item)
	case "policy/v1/poddisruptionbudgets":
		projectPDB(u.Object, &item)
	case "v1/resourcequotas":
		projectResourceQuota(u.Object, &item)
	case "v1/limitranges":
		projectLimitRange(u.Object, &item)
	case "v1/persistentvolumes":
		projectPV(u.Object, &item)
	case "storage.k8s.io/v1/storageclasses":
		projectStorageClass(u.Object, &item)
	case "v1/serviceaccounts":
		projectServiceAccount(u.Object, &item)
	case "rbac.authorization.k8s.io/v1/roles", "rbac.authorization.k8s.io/v1/clusterroles":
		projectRole(u.Object, &item)
	case "rbac.authorization.k8s.io/v1/rolebindings", "rbac.authorization.k8s.io/v1/clusterrolebindings":
		projectRoleBinding(u.Object, &item)
	case "networking.k8s.io/v1/networkpolicies":
		projectNetworkPolicy(u.Object, &item)
	case "networking.k8s.io/v1/ingressclasses":
		projectIngressClass(u.Object, &item)
	case "v1/endpoints":
		projectEndpoints(u.Object, &item)
	case "discovery.k8s.io/v1/endpointslices":
		projectEndpointSlice(u.Object, &item)
	case "v1/services":
		projectService(u.Object, &item)
	case "networking.k8s.io/v1/ingresses":
		projectIngress(u.Object, &item)
	case "v1/configmaps":
		projectConfigMap(u.Object, &item)
	case "v1/secrets":
		projectSecret(u.Object, &item)
	case "v1/persistentvolumeclaims":
		projectPVC(u.Object, &item)
	default:
		projectGenericCRD(u.Object, &item, printerColumns)
	}
	return item
}

func projectNode(obj map[string]any, item *types.CompactItem) {
	ready := false
	conds, _, _ := unstructured.NestedSlice(obj, "status", "conditions")
	for _, c := range conds {
		m, ok := c.(map[string]any)
		if !ok {
			continue
		}
		t, _ := m["type"].(string)
		s, _ := m["status"].(string)
		if t == "Ready" {
			ready = s == "True"
		} else if s == "True" && (t == "MemoryPressure" || t == "DiskPressure" || t == "PIDPressure" || t == "NetworkUnavailable") {
			item.Warnings = append(item.Warnings, fmt.Sprintf("%s=True", t))
		}
	}
	unsched, _, _ := unstructured.NestedBool(obj, "spec", "unschedulable")
	switch {
	case unsched && ready:
		item.Status = "Ready,SchedulingDisabled"
	case unsched:
		item.Status = "NotReady,SchedulingDisabled"
	case ready:
		item.Status = "Ready"
	default:
		item.Status = "NotReady"
		item.Warnings = append(item.Warnings, "Node NotReady")
	}

	var roles []string
	for k := range item.Labels {
		if strings.HasPrefix(k, "node-role.kubernetes.io/") {
			if role := strings.TrimPrefix(k, "node-role.kubernetes.io/"); role != "" {
				roles = append(roles, role)
			}
		}
	}
	if len(roles) == 0 {
		roles = []string{"worker"}
	}
	sort.Strings(roles)

	kubeletVer, _, _ := unstructured.NestedString(obj, "status", "nodeInfo", "kubeletVersion")
	osImg, _, _ := unstructured.NestedString(obj, "status", "nodeInfo", "osImage")
	arch, _, _ := unstructured.NestedString(obj, "status", "nodeInfo", "architecture")
	cpuCap, _, _ := unstructured.NestedString(obj, "status", "capacity", "cpu")
	memCap, _, _ := unstructured.NestedString(obj, "status", "capacity", "memory")

	var internalIP string
	addrs, _, _ := unstructured.NestedSlice(obj, "status", "addresses")
	for _, a := range addrs {
		m, ok := a.(map[string]any)
		if !ok {
			continue
		}
		if t, _ := m["type"].(string); t == "InternalIP" {
			internalIP, _ = m["address"].(string)
			break
		}
	}

	taints, _, _ := unstructured.NestedSlice(obj, "spec", "taints")

	item.Summary = map[string]any{
		"roles":          roles,
		"version":        kubeletVer,
		"kubeletVersion": kubeletVer,
		"internalIp":     internalIP,
		"internalIP":     internalIP,
		"osImage":        osImg,
		"arch":           arch,
		"cpu":            cpuCap,
		"cpuCapacity":    cpuCap,
		"memory":         memCap,
		"memoryCapacity": memCap,
		"taintsCount":    len(taints),
	}
}

func projectNamespace(obj map[string]any, item *types.CompactItem) {
	phase, _, _ := unstructured.NestedString(obj, "status", "phase")
	if phase == "" {
		phase = "Active"
	}
	item.Status = phase
	fins, _, _ := unstructured.NestedStringSlice(obj, "spec", "finalizers")
	item.Summary = map[string]any{
		"phase":      phase,
		"finalizers": len(fins),
	}
}

func projectEvent(obj map[string]any, item *types.CompactItem) {
	evType, _, _ := unstructured.NestedString(obj, "type")
	if evType == "" {
		evType = "Normal"
	}
	reason, _, _ := unstructured.NestedString(obj, "reason")
	msg, _, _ := unstructured.NestedString(obj, "message")
	count, _, _ := unstructured.NestedInt64(obj, "count")
	invKind, _, _ := unstructured.NestedString(obj, "involvedObject", "kind")
	invName, _, _ := unstructured.NestedString(obj, "involvedObject", "name")
	if invKind == "" {
		invKind, _, _ = unstructured.NestedString(obj, "regarding", "kind")
		invName, _, _ = unstructured.NestedString(obj, "regarding", "name")
	}
	src, _, _ := unstructured.NestedString(obj, "source", "component")
	lastTS, _, _ := unstructured.NestedString(obj, "lastTimestamp")
	if lastTS == "" {
		lastTS, _, _ = unstructured.NestedString(obj, "eventTime")
	}
	if lastTS == "" {
		lastTS = item.CreationTimestamp
	}
	item.Status = evType
	if evType == "Warning" && msg != "" {
		item.Warnings = append(item.Warnings, msg)
	}
	item.Summary = map[string]any{
		"type":           evType,
		"reason":         reason,
		"message":        msg,
		"count":          count,
		"involvedObject": strings.Trim(invKind+"/"+invName, "/"),
		"involvedKind":   invKind,
		"involvedName":   invName,
		"objectName":     invName,
		"source":         src,
		"lastTimestamp":  lastTS,
		"lastSeen":       lastTS,
	}
}

func projectPod(obj map[string]any, item *types.CompactItem) {
	phase, _, _ := unstructured.NestedString(obj, "status", "phase")
	nodeName, _, _ := unstructured.NestedString(obj, "spec", "nodeName")
	podIP, _, _ := unstructured.NestedString(obj, "status", "podIP")
	qos, _, _ := unstructured.NestedString(obj, "status", "qosClass")

	specContainers, _, _ := unstructured.NestedSlice(obj, "spec", "containers")
	totalContainers := len(specContainers)
	containerNames := make([]string, 0, totalContainers)
	podPorts := make([]map[string]any, 0)
	for _, c := range specContainers {
		if m, ok := c.(map[string]any); ok {
			if n, _ := m["name"].(string); n != "" {
				containerNames = append(containerNames, n)
			}
			if cPorts, ok := m["ports"].([]any); ok {
				for _, cpRaw := range cPorts {
					cp, ok := cpRaw.(map[string]any)
					if !ok {
						continue
					}
					var portNum int64
					if p, ok := cp["containerPort"].(int64); ok {
						portNum = p
					} else if pf, ok := cp["containerPort"].(float64); ok {
						portNum = int64(pf)
					}
					proto, _ := cp["protocol"].(string)
					if proto == "" {
						proto = "TCP"
					}
					pName, _ := cp["name"].(string)
					podPorts = append(podPorts, map[string]any{
						"name":          pName,
						"containerPort": portNum,
						"protocol":      proto,
					})
				}
			}
		}
	}

	pvcNames := make([]string, 0)
	volumes, _, _ := unstructured.NestedSlice(obj, "spec", "volumes")
	for _, vRaw := range volumes {
		vMap, ok := vRaw.(map[string]any)
		if !ok {
			continue
		}
		if claimName, found, _ := unstructured.NestedString(vMap, "persistentVolumeClaim", "claimName"); found && claimName != "" {
			pvcNames = append(pvcNames, claimName)
		}
	}

	statuses, _, _ := unstructured.NestedSlice(obj, "status", "containerStatuses")
	initStatuses, _, _ := unstructured.NestedSlice(obj, "status", "initContainerStatuses")
	readyCount := 0
	var restarts int64
	restarting := false
	waitingReason := ""
	for _, stRaw := range statuses {
		m, ok := stRaw.(map[string]any)
		if !ok {
			continue
		}
		if r, _ := m["ready"].(bool); r {
			readyCount++
		}
		var rc int64
		if v, ok := m["restartCount"].(int64); ok {
			rc = v
		} else if rcf, ok := m["restartCount"].(float64); ok {
			rc = int64(rcf)
		}
		restarts += rc
		if rc > 0 {
			restarting = true
		}
		if lastState, ok := m["lastState"].(map[string]any); ok {
			if term, ok := lastState["terminated"].(map[string]any); ok && term != nil {
				restarting = true
			}
		}
		if wr, _, _ := unstructured.NestedString(m, "state", "waiting", "reason"); wr != "" {
			if waitingReason == "" {
				waitingReason = wr
			}
			wMsg, _, _ := unstructured.NestedString(m, "state", "waiting", "message")
			if wMsg != "" {
				item.Warnings = append(item.Warnings, fmt.Sprintf("%s: %s", wr, wMsg))
			} else {
				item.Warnings = append(item.Warnings, wr)
			}
		}
		if tr, _, _ := unstructured.NestedString(m, "state", "terminated", "reason"); tr != "" && tr != "Completed" {
			item.Warnings = append(item.Warnings, tr)
		}
	}
	for _, stRaw := range initStatuses {
		m, ok := stRaw.(map[string]any)
		if !ok {
			continue
		}
		var rc int64
		if v, ok := m["restartCount"].(int64); ok {
			rc = v
		} else if rcf, ok := m["restartCount"].(float64); ok {
			rc = int64(rcf)
		}
		if rc > 0 {
			restarting = true
		}
		if lastState, ok := m["lastState"].(map[string]any); ok {
			if term, ok := lastState["terminated"].(map[string]any); ok && term != nil {
				restarting = true
			}
		}
	}

	delTS, _, _ := unstructured.NestedString(obj, "metadata", "deletionTimestamp")
	switch {
	case delTS != "":
		item.Status = "Terminating"
	case waitingReason != "":
		item.Status = waitingReason
	case phase != "":
		item.Status = phase
	default:
		item.Status = "Unknown"
	}

	var controlledBy string
	ownerRefs, _, _ := unstructured.NestedSlice(obj, "metadata", "ownerReferences")
	for _, rawRef := range ownerRefs {
		ref, ok := rawRef.(map[string]any)
		if !ok {
			continue
		}
		oKind, _ := ref["kind"].(string)
		oName, _ := ref["name"].(string)
		if oKind == "" || oName == "" {
			continue
		}
		val := oKind + "/" + oName
		if isCtrl, _ := ref["controller"].(bool); isCtrl {
			controlledBy = val
			break
		}
		if controlledBy == "" {
			controlledBy = val
		}
	}

	item.Summary = map[string]any{
		"phase":        phase,
		"ready":        fmt.Sprintf("%d/%d", readyCount, totalContainers),
		"restarts":     restarts,
		"restarting":   restarting,
		"controlledBy": controlledBy,
		"nodeName":     nodeName,
		"podIp":        podIP,
		"qosClass":     qos,
		"containers":   containerNames,
		"ports":        podPorts,
		"pvcNames":     pvcNames,
		"ownerRefs":    extractOwnerRefs(obj),
	}
}

func projectDeployment(obj map[string]any, item *types.CompactItem) {
	desired, hasDesired, _ := unstructured.NestedInt64(obj, "spec", "replicas")
	if !hasDesired {
		desired = 1
	}
	ready, _, _ := unstructured.NestedInt64(obj, "status", "readyReplicas")
	updated, _, _ := unstructured.NestedInt64(obj, "status", "updatedReplicas")
	available, _, _ := unstructured.NestedInt64(obj, "status", "availableReplicas")
	strategy, _, _ := unstructured.NestedString(obj, "spec", "strategy", "type")

	switch {
	case desired == 0:
		item.Status = "ScaledToZero"
	case available >= desired && updated >= desired:
		item.Status = "Available"
	case updated < desired || ready < desired:
		item.Status = "Progressing"
	default:
		item.Status = "Degraded"
	}

	item.Summary = map[string]any{
		"ready":     fmt.Sprintf("%d/%d", ready, desired),
		"replicas":  desired,
		"upToDate":  updated,
		"available": available,
		"strategy":  strategy,
		"images":    extractTemplateImages(obj),
	}
}

func projectStatefulSet(obj map[string]any, item *types.CompactItem) {
	desired, hasDesired, _ := unstructured.NestedInt64(obj, "spec", "replicas")
	if !hasDesired {
		desired = 1
	}
	ready, _, _ := unstructured.NestedInt64(obj, "status", "readyReplicas")
	current, _, _ := unstructured.NestedInt64(obj, "status", "currentReplicas")
	svcName, _, _ := unstructured.NestedString(obj, "spec", "serviceName")

	if ready >= desired {
		item.Status = "Ready"
	} else {
		item.Status = "Updating"
	}

	item.Summary = map[string]any{
		"ready":       fmt.Sprintf("%d/%d", ready, desired),
		"replicas":    desired,
		"current":     current,
		"serviceName": svcName,
		"images":      extractTemplateImages(obj),
	}
}

func projectDaemonSet(obj map[string]any, item *types.CompactItem) {
	desired, _, _ := unstructured.NestedInt64(obj, "status", "desiredNumberScheduled")
	current, _, _ := unstructured.NestedInt64(obj, "status", "currentNumberScheduled")
	ready, _, _ := unstructured.NestedInt64(obj, "status", "numberReady")
	upToDate, _, _ := unstructured.NestedInt64(obj, "status", "updatedNumberScheduled")
	available, _, _ := unstructured.NestedInt64(obj, "status", "numberAvailable")

	if ready >= desired && desired > 0 {
		item.Status = "Ready"
	} else if desired == 0 {
		item.Status = "Idle"
	} else {
		item.Status = "Progressing"
	}

	nsMap, _, _ := unstructured.NestedStringMap(obj, "spec", "template", "spec", "nodeSelector")
	nodeSelectorParts := make([]string, 0, len(nsMap))
	for k, v := range nsMap {
		nodeSelectorParts = append(nodeSelectorParts, k+"="+v)
	}
	sort.Strings(nodeSelectorParts)

	item.Summary = map[string]any{
		"desired":      desired,
		"current":      current,
		"ready":        ready,
		"upToDate":     upToDate,
		"available":    available,
		"nodeSelector": strings.Join(nodeSelectorParts, ", "),
		"images":       extractTemplateImages(obj),
	}
}

func projectJob(obj map[string]any, item *types.CompactItem) {
	completions, hasComp, _ := unstructured.NestedInt64(obj, "spec", "completions")
	if !hasComp {
		completions = 1
	}
	succeeded, _, _ := unstructured.NestedInt64(obj, "status", "succeeded")
	failed, _, _ := unstructured.NestedInt64(obj, "status", "failed")
	active, _, _ := unstructured.NestedInt64(obj, "status", "active")
	startTime, _, _ := unstructured.NestedString(obj, "status", "startTime")
	completionTime, _, _ := unstructured.NestedString(obj, "status", "completionTime")

	switch {
	case succeeded >= completions && completions > 0:
		item.Status = "Complete"
	case failed > 0 && active == 0:
		item.Status = "Failed"
		item.Warnings = append(item.Warnings, fmt.Sprintf("Job has %d failed pods", failed))
	case active > 0:
		item.Status = "Running"
	default:
		item.Status = "Pending"
	}

	item.Summary = map[string]any{
		"completions":    fmt.Sprintf("%d/%d", succeeded, completions),
		"succeeded":      succeeded,
		"failed":         failed,
		"active":         active,
		"startTime":      startTime,
		"completionTime": completionTime,
		"ownerRefs":      extractOwnerRefs(obj),
	}
}

func projectService(obj map[string]any, item *types.CompactItem) {
	svcType, _, _ := unstructured.NestedString(obj, "spec", "type")
	if svcType == "" {
		svcType = "ClusterIP"
	}
	clusterIP, _, _ := unstructured.NestedString(obj, "spec", "clusterIP")
	extIPs, _, _ := unstructured.NestedStringSlice(obj, "spec", "externalIPs")

	var lbIPs []string
	ingresses, _, _ := unstructured.NestedSlice(obj, "status", "loadBalancer", "ingress")
	for _, ing := range ingresses {
		m, ok := ing.(map[string]any)
		if !ok {
			continue
		}
		if ip, _ := m["ip"].(string); ip != "" {
			lbIPs = append(lbIPs, ip)
		} else if host, _ := m["hostname"].(string); host != "" {
			lbIPs = append(lbIPs, host)
		}
	}

	if svcType == "LoadBalancer" && len(lbIPs) == 0 && len(extIPs) == 0 {
		item.Status = "Pending"
	} else {
		item.Status = "Active"
	}

	ports, _, _ := unstructured.NestedSlice(obj, "spec", "ports")
	svcPorts := make([]map[string]any, 0, len(ports))
	var portLabels []string
	for _, p := range ports {
		m, ok := p.(map[string]any)
		if !ok {
			continue
		}
		portNum, _ := m["port"].(int64)
		if portNum == 0 {
			if pf, ok := m["port"].(float64); ok {
				portNum = int64(pf)
			}
		}
		proto, _ := m["protocol"].(string)
		if proto == "" {
			proto = "TCP"
		}
		pName, _ := m["name"].(string)
		targetPort := m["targetPort"]
		if tpf, ok := targetPort.(float64); ok {
			targetPort = int64(tpf)
		}
		svcPorts = append(svcPorts, map[string]any{
			"name":       pName,
			"port":       portNum,
			"targetPort": targetPort,
			"protocol":   proto,
		})
		portLabels = append(portLabels, fmt.Sprintf("%d/%s", portNum, proto))
	}

	allExt := append(extIPs, lbIPs...)
	item.Summary = map[string]any{
		"type":        svcType,
		"clusterIp":   clusterIP,
		"clusterIP":   clusterIP,
		"externalIps": allExt,
		"externalIP":  allExt,
		"ports":       svcPorts,
		"portLabels":  portLabels,
	}
}

func projectIngress(obj map[string]any, item *types.CompactItem) {
	className, _, _ := unstructured.NestedString(obj, "spec", "ingressClassName")
	rules, _, _ := unstructured.NestedSlice(obj, "spec", "rules")
	hosts := make([]string, 0, len(rules))
	for _, r := range rules {
		if m, ok := r.(map[string]any); ok {
			if h, _ := m["host"].(string); h != "" {
				hosts = append(hosts, h)
			}
		}
	}
	var addrs []string
	lbIng, _, _ := unstructured.NestedSlice(obj, "status", "loadBalancer", "ingress")
	for _, ing := range lbIng {
		if m, ok := ing.(map[string]any); ok {
			if ip, _ := m["ip"].(string); ip != "" {
				addrs = append(addrs, ip)
			} else if h, _ := m["hostname"].(string); h != "" {
				addrs = append(addrs, h)
			}
		}
	}
	if len(addrs) > 0 {
		item.Status = "Active"
	} else {
		item.Status = "Pending"
	}
	item.Summary = map[string]any{
		"className":     className,
		"hosts":         hosts,
		"addresses":     addrs,
		"loadBalancers": addrs,
		"rulesCount":    len(rules),
	}
}

func projectConfigMap(obj map[string]any, item *types.CompactItem) {
	dataMap, _, _ := unstructured.NestedMap(obj, "data")
	binMap, _, _ := unstructured.NestedMap(obj, "binaryData")
	keys := make([]string, 0, len(dataMap)+len(binMap))
	for k := range dataMap {
		keys = append(keys, k)
	}
	for k := range binMap {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	item.Status = "Active"
	item.Summary = map[string]any{
		"dataCount": len(keys),
		"keys":      keys,
	}
}

// IsSensitiveSecretAnnotation reports whether an annotation key may embed Secret payloads.
func IsSensitiveSecretAnnotation(key string) bool {
	low := strings.ToLower(key)
	return key == "kubectl.kubernetes.io/last-applied-configuration" ||
		strings.Contains(low, "last-applied") ||
		strings.Contains(low, "token-secret")
}

// StripSensitiveSecretAnnotations returns a cloned annotation map with sensitive Secret annotations removed.
func StripSensitiveSecretAnnotations(ann map[string]string) map[string]string {
	clean := make(map[string]string, len(ann))
	for k, v := range ann {
		if IsSensitiveSecretAnnotation(k) {
			continue
		}
		clean[k] = v
	}
	return clean
}

func extractOwnerRefs(obj map[string]any) []map[string]string {
	ownerRefs, _, _ := unstructured.NestedSlice(obj, "metadata", "ownerReferences")
	out := make([]map[string]string, 0, len(ownerRefs))
	for _, rawRef := range ownerRefs {
		ref, ok := rawRef.(map[string]any)
		if !ok {
			continue
		}
		kind, _ := ref["kind"].(string)
		name, _ := ref["name"].(string)
		uid, _ := ref["uid"].(string)
		if kind == "" && name == "" && uid == "" {
			continue
		}
		out = append(out, map[string]string{
			"kind": kind,
			"name": name,
			"uid":  uid,
		})
	}
	return out
}

// projectSecret strictly masks .data / .stringData values and strips sensitive annotations from CompactItem.
func projectSecret(obj map[string]any, item *types.CompactItem) {
	item.Annotations = StripSensitiveSecretAnnotations(item.Annotations)
	secretType, _, _ := unstructured.NestedString(obj, "type")
	if secretType == "" {
		secretType = "Opaque"
	}
	dataMap, _, _ := unstructured.NestedMap(obj, "data")
	strMap, _, _ := unstructured.NestedMap(obj, "stringData")
	keySet := make(map[string]bool, len(dataMap)+len(strMap))
	for k := range dataMap {
		keySet[k] = true
	}
	for k := range strMap {
		keySet[k] = true
	}
	keys := make([]string, 0, len(keySet))
	for k := range keySet {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	item.Status = "Active"
	item.Raw = nil // Never embed secret values in compact list items.
	item.Summary = map[string]any{
		"type":       secretType,
		"dataCount":  len(keys),
		"keysCount":  len(keys),
		"keys":       keys,
		"dataMasked": true,
	}
}

func projectPVC(obj map[string]any, item *types.CompactItem) {
	phase, _, _ := unstructured.NestedString(obj, "status", "phase")
	if phase == "" {
		phase = "Pending"
	}
	volName, _, _ := unstructured.NestedString(obj, "spec", "volumeName")
	storageClass, _, _ := unstructured.NestedString(obj, "spec", "storageClassName")
	accessModes, _, _ := unstructured.NestedStringSlice(obj, "spec", "accessModes")
	capStorage, _, _ := unstructured.NestedString(obj, "status", "capacity", "storage")
	if capStorage == "" {
		capStorage, _, _ = unstructured.NestedString(obj, "spec", "resources", "requests", "storage")
	}

	item.Status = phase
	if phase == "Lost" {
		item.Warnings = append(item.Warnings, "PVC volume lost")
	}
	item.Summary = map[string]any{
		"phase":        phase,
		"volumeName":   volName,
		"capacity":     capStorage,
		"accessModes":  accessModes,
		"storageClass": storageClass,
	}
}

func projectGenericCRD(obj map[string]any, item *types.CompactItem, printerColumns []types.PrinterColumn) {
	phase, _, _ := unstructured.NestedString(obj, "status", "phase")
	if phase != "" {
		item.Status = phase
	} else {
		ready := EvaluateJSONPath(obj, `.status.conditions[?(@.type=="Ready")].status`)
		switch ready {
		case "True":
			item.Status = "Ready"
		case "False":
			item.Status = "NotReady"
		default:
			item.Status = "Active"
		}
	}

	colsMap := make(map[string]string, len(printerColumns))
	summary := make(map[string]any, len(printerColumns)+1)
	for _, col := range printerColumns {
		if col.Name == "" || col.JSONPath == "" {
			continue
		}
		val := EvaluateJSONPath(obj, col.JSONPath)
		colsMap[col.Name] = val
		if col.Name != "columns" {
			summary[col.Name] = val
		}
	}
	summary["columns"] = colsMap
	item.Summary = summary
}

func extractTemplateImages(obj map[string]any) []string {
	containers, _, _ := unstructured.NestedSlice(obj, "spec", "template", "spec", "containers")
	images := make([]string, 0, len(containers))
	for _, c := range containers {
		if m, ok := c.(map[string]any); ok {
			if img, _ := m["image"].(string); img != "" {
				images = append(images, img)
			}
		}
	}
	return images
}

func projectCronJob(obj map[string]any, item *types.CompactItem) {
	schedule, _, _ := unstructured.NestedString(obj, "spec", "schedule")
	suspend, _, _ := unstructured.NestedBool(obj, "spec", "suspend")
	lastSchedule, _, _ := unstructured.NestedString(obj, "status", "lastScheduleTime")
	lastSuccess, _, _ := unstructured.NestedString(obj, "status", "lastSuccessfulTime")
	activeSlice, _, _ := unstructured.NestedSlice(obj, "status", "active")

	if suspend {
		item.Status = "Suspended"
	} else {
		item.Status = "Active"
	}

	containers, _, _ := unstructured.NestedSlice(obj, "spec", "jobTemplate", "spec", "template", "spec", "containers")
	images := make([]string, 0, len(containers))
	for _, c := range containers {
		if m, ok := c.(map[string]any); ok {
			if img, _ := m["image"].(string); img != "" {
				images = append(images, img)
			}
		}
	}

	item.Summary = map[string]any{
		"schedule":           schedule,
		"suspend":            suspend,
		"active":             len(activeSlice),
		"lastScheduleTime":   lastSchedule,
		"lastSuccessfulTime": lastSuccess,
		"images":             images,
	}
}

func projectReplicaSet(obj map[string]any, item *types.CompactItem) {
	desired, hasDesired, _ := unstructured.NestedInt64(obj, "spec", "replicas")
	if !hasDesired {
		desired = 1
	}
	current, _, _ := unstructured.NestedInt64(obj, "status", "replicas")
	ready, _, _ := unstructured.NestedInt64(obj, "status", "readyReplicas")
	available, _, _ := unstructured.NestedInt64(obj, "status", "availableReplicas")

	switch {
	case desired == 0 && current == 0:
		item.Status = "ScaledToZero"
	case ready >= desired && desired > 0:
		item.Status = "Ready"
	default:
		item.Status = "Progressing"
	}

	var controlledBy string
	ownerRefs, _, _ := unstructured.NestedSlice(obj, "metadata", "ownerReferences")
	for _, rawRef := range ownerRefs {
		if ref, ok := rawRef.(map[string]any); ok {
			k, _ := ref["kind"].(string)
			n, _ := ref["name"].(string)
			if k != "" && n != "" {
				controlledBy = k + "/" + n
				if isCtrl, _ := ref["controller"].(bool); isCtrl {
					break
				}
			}
		}
	}

	item.Summary = map[string]any{
		"ready":        fmt.Sprintf("%d/%d", ready, desired),
		"desired":      desired,
		"current":      current,
		"available":    available,
		"controlledBy": controlledBy,
		"images":       extractTemplateImages(obj),
	}
}

func projectHPA(obj map[string]any, item *types.CompactItem) {
	refKind, _, _ := unstructured.NestedString(obj, "spec", "scaleTargetRef", "kind")
	refName, _, _ := unstructured.NestedString(obj, "spec", "scaleTargetRef", "name")
	minRep, hasMin, _ := unstructured.NestedInt64(obj, "spec", "minReplicas")
	if !hasMin {
		minRep = 1
	}
	maxRep, _, _ := unstructured.NestedInt64(obj, "spec", "maxReplicas")
	curRep, _, _ := unstructured.NestedInt64(obj, "status", "currentReplicas")
	desRep, _, _ := unstructured.NestedInt64(obj, "status", "desiredReplicas")

	conds, _, _ := unstructured.NestedSlice(obj, "status", "conditions")
	for _, c := range conds {
		m, ok := c.(map[string]any)
		if !ok {
			continue
		}
		t, _ := m["type"].(string)
		s, _ := m["status"].(string)
		msg, _ := m["message"].(string)
		if (t == "AbleToScale" || t == "ScalingActive") && s == "False" && msg != "" {
			item.Warnings = append(item.Warnings, msg)
		}
	}

	switch {
	case maxRep > 0 && curRep >= maxRep:
		item.Status = "AtMax"
	case curRep == 0 && desRep == 0:
		item.Status = "ScaledToZero"
	default:
		item.Status = "Active"
	}

	ref := strings.Trim(refKind+"/"+refName, "/")
	item.Summary = map[string]any{
		"reference":       ref,
		"minReplicas":     minRep,
		"maxReplicas":     maxRep,
		"currentReplicas": curRep,
		"desiredReplicas": desRep,
	}
}

func projectPDB(obj map[string]any, item *types.CompactItem) {
	minAvail, hasMin, _ := unstructured.NestedFieldNoCopy(obj, "spec", "minAvailable")
	maxUnavail, hasMax, _ := unstructured.NestedFieldNoCopy(obj, "spec", "maxUnavailable")
	curHealthy, _, _ := unstructured.NestedInt64(obj, "status", "currentHealthy")
	desHealthy, _, _ := unstructured.NestedInt64(obj, "status", "desiredHealthy")
	allowed, _, _ := unstructured.NestedInt64(obj, "status", "disruptionsAllowed")
	expected, _, _ := unstructured.NestedInt64(obj, "status", "expectedPods")

	if curHealthy >= desHealthy {
		item.Status = "Healthy"
	} else {
		item.Status = "Degraded"
	}
	if allowed == 0 && expected > 0 {
		item.Warnings = append(item.Warnings, "No voluntary disruptions currently allowed")
	}

	summary := map[string]any{
		"currentHealthy":     curHealthy,
		"desiredHealthy":     desHealthy,
		"disruptionsAllowed": allowed,
		"expectedPods":       expected,
	}
	if hasMin && minAvail != nil {
		summary["minAvailable"] = minAvail
	}
	if hasMax && maxUnavail != nil {
		summary["maxUnavailable"] = maxUnavail
	}
	item.Summary = summary
}

func projectResourceQuota(obj map[string]any, item *types.CompactItem) {
	hard, _, _ := unstructured.NestedMap(obj, "status", "hard")
	used, _, _ := unstructured.NestedMap(obj, "status", "used")
	scopes, _, _ := unstructured.NestedStringSlice(obj, "spec", "scopes")
	if hard == nil {
		hard = map[string]any{}
	}
	if used == nil {
		used = map[string]any{}
	}
	item.Status = "Active"
	item.Summary = map[string]any{
		"scopes":    scopes,
		"hardCount": len(hard),
		"hard":      hard,
		"used":      used,
	}
}

func projectLimitRange(obj map[string]any, item *types.CompactItem) {
	limits, _, _ := unstructured.NestedSlice(obj, "spec", "limits")
	typesSet := make(map[string]bool)
	for _, raw := range limits {
		if m, ok := raw.(map[string]any); ok {
			if t, _ := m["type"].(string); t != "" {
				typesSet[t] = true
			}
		}
	}
	limitTypes := make([]string, 0, len(typesSet))
	for t := range typesSet {
		limitTypes = append(limitTypes, t)
	}
	sort.Strings(limitTypes)
	item.Status = "Active"
	item.Summary = map[string]any{
		"limitsCount": len(limits),
		"types":       limitTypes,
	}
}

func projectPV(obj map[string]any, item *types.CompactItem) {
	phase, _, _ := unstructured.NestedString(obj, "status", "phase")
	if phase == "" {
		phase = "Available"
	}
	capStorage, _, _ := unstructured.NestedString(obj, "spec", "capacity", "storage")
	accessModes, _, _ := unstructured.NestedStringSlice(obj, "spec", "accessModes")
	reclaimPolicy, _, _ := unstructured.NestedString(obj, "spec", "persistentVolumeReclaimPolicy")
	storageClass, _, _ := unstructured.NestedString(obj, "spec", "storageClassName")
	claimNS, _, _ := unstructured.NestedString(obj, "spec", "claimRef", "namespace")
	claimName, _, _ := unstructured.NestedString(obj, "spec", "claimRef", "name")
	claim := strings.Trim(claimNS+"/"+claimName, "/")

	item.Status = phase
	if phase == "Failed" || phase == "Released" {
		item.Warnings = append(item.Warnings, fmt.Sprintf("PV status is %s", phase))
	}
	item.Summary = map[string]any{
		"phase":         phase,
		"capacity":      capStorage,
		"accessModes":   accessModes,
		"reclaimPolicy": reclaimPolicy,
		"storageClass":  storageClass,
		"claim":         claim,
	}
}

func projectStorageClass(obj map[string]any, item *types.CompactItem) {
	provisioner, _, _ := unstructured.NestedString(obj, "provisioner")
	reclaimPolicy, _, _ := unstructured.NestedString(obj, "reclaimPolicy")
	bindingMode, _, _ := unstructured.NestedString(obj, "volumeBindingMode")
	allowExpand, _, _ := unstructured.NestedBool(obj, "allowVolumeExpansion")
	isDefault := item.Annotations["storageclass.kubernetes.io/is-default-class"] == "true" ||
		item.Annotations["storageclass.beta.kubernetes.io/is-default-class"] == "true"

	if isDefault {
		item.Status = "Default"
	} else {
		item.Status = "Active"
	}
	item.Summary = map[string]any{
		"provisioner":          provisioner,
		"reclaimPolicy":        reclaimPolicy,
		"volumeBindingMode":    bindingMode,
		"allowVolumeExpansion": allowExpand,
		"isDefault":            isDefault,
	}
}

func projectServiceAccount(obj map[string]any, item *types.CompactItem) {
	secrets, _, _ := unstructured.NestedSlice(obj, "secrets")
	pullSecrets, _, _ := unstructured.NestedSlice(obj, "imagePullSecrets")
	automount, hasAutomount, _ := unstructured.NestedBool(obj, "automountServiceAccountToken")
	if !hasAutomount {
		automount = true
	}
	item.Status = "Active"
	item.Summary = map[string]any{
		"secretsCount":          len(secrets),
		"imagePullSecretsCount": len(pullSecrets),
		"automountToken":        automount,
	}
}

func projectRole(obj map[string]any, item *types.CompactItem) {
	rules, _, _ := unstructured.NestedSlice(obj, "rules")
	_, hasAggregation, _ := unstructured.NestedMap(obj, "aggregationRule")
	item.Status = "Active"
	item.Summary = map[string]any{
		"rulesCount":  len(rules),
		"aggregated":  hasAggregation,
	}
}

func projectRoleBinding(obj map[string]any, item *types.CompactItem) {
	roleKind, _, _ := unstructured.NestedString(obj, "roleRef", "kind")
	roleName, _, _ := unstructured.NestedString(obj, "roleRef", "name")
	subjectsSlice, _, _ := unstructured.NestedSlice(obj, "subjects")
	subjects := make([]string, 0, len(subjectsSlice))
	for _, raw := range subjectsSlice {
		if m, ok := raw.(map[string]any); ok {
			k, _ := m["kind"].(string)
			n, _ := m["name"].(string)
			if k != "" && n != "" {
				subjects = append(subjects, k+"/"+n)
			} else if n != "" {
				subjects = append(subjects, n)
			}
		}
	}
	item.Status = "Active"
	item.Summary = map[string]any{
		"roleRef":       strings.Trim(roleKind+"/"+roleName, "/"),
		"roleKind":      roleKind,
		"roleName":      roleName,
		"subjectsCount": len(subjectsSlice),
		"subjects":      subjects,
	}
}

func projectNetworkPolicy(obj map[string]any, item *types.CompactItem) {
	policyTypes, _, _ := unstructured.NestedStringSlice(obj, "spec", "policyTypes")
	ingress, _, _ := unstructured.NestedSlice(obj, "spec", "ingress")
	egress, _, _ := unstructured.NestedSlice(obj, "spec", "egress")
	matchLabels, _, _ := unstructured.NestedStringMap(obj, "spec", "podSelector", "matchLabels")
	podSelector := "<all pods>"
	if len(matchLabels) > 0 {
		parts := make([]string, 0, len(matchLabels))
		for k, v := range matchLabels {
			parts = append(parts, k+"="+v)
		}
		sort.Strings(parts)
		podSelector = strings.Join(parts, ", ")
	}
	item.Status = "Active"
	item.Summary = map[string]any{
		"policyTypes":  policyTypes,
		"ingressRules": len(ingress),
		"egressRules":  len(egress),
		"podSelector":  podSelector,
	}
}

func projectIngressClass(obj map[string]any, item *types.CompactItem) {
	controller, _, _ := unstructured.NestedString(obj, "spec", "controller")
	isDefault := item.Annotations["ingressclass.kubernetes.io/is-default-class"] == "true"
	if isDefault {
		item.Status = "Default"
	} else {
		item.Status = "Active"
	}
	item.Summary = map[string]any{
		"controller": controller,
		"isDefault":  isDefault,
	}
}

func projectEndpoints(obj map[string]any, item *types.CompactItem) {
	subsets, _, _ := unstructured.NestedSlice(obj, "subsets")
	var readyCount, notReadyCount int
	var endpoints []string

	for _, rawSub := range subsets {
		sub, ok := rawSub.(map[string]any)
		if !ok {
			continue
		}
		addrs, _ := sub["addresses"].([]any)
		notReady, _ := sub["notReadyAddresses"].([]any)
		ports, _ := sub["ports"].([]any)
		readyCount += len(addrs)
		notReadyCount += len(notReady)

		var firstPort int64
		for _, p := range ports {
			if pm, ok := p.(map[string]any); ok {
				if pn, ok := pm["port"].(int64); ok && pn > 0 {
					firstPort = pn
					break
				}
				if pf, ok := pm["port"].(float64); ok && pf > 0 {
					firstPort = int64(pf)
					break
				}
			}
		}
		for _, a := range addrs {
			if am, ok := a.(map[string]any); ok {
				if ip, _ := am["ip"].(string); ip != "" && len(endpoints) < 8 {
					if firstPort > 0 {
						endpoints = append(endpoints, fmt.Sprintf("%s:%d", ip, firstPort))
					} else {
						endpoints = append(endpoints, ip)
					}
				}
			}
		}
	}

	switch {
	case readyCount > 0:
		item.Status = "Ready"
	case notReadyCount > 0:
		item.Status = "NotReady"
	default:
		item.Status = "Empty"
	}
	if endpoints == nil {
		endpoints = []string{}
	}
	item.Summary = map[string]any{
		"endpoints":     endpoints,
		"readyCount":    readyCount,
		"notReadyCount": notReadyCount,
	}
}

func projectEndpointSlice(obj map[string]any, item *types.CompactItem) {
	addressType, _, _ := unstructured.NestedString(obj, "addressType")
	eps, _, _ := unstructured.NestedSlice(obj, "endpoints")
	portsSlice, _, _ := unstructured.NestedSlice(obj, "ports")
	readyCount := 0
	for _, raw := range eps {
		m, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		ready, found, _ := unstructured.NestedBool(m, "conditions", "ready")
		if !found || ready {
			readyCount++
		}
	}
	portLabels := make([]string, 0, len(portsSlice))
	for _, raw := range portsSlice {
		m, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		var pn int64
		if v, ok := m["port"].(int64); ok {
			pn = v
		} else if vf, ok := m["port"].(float64); ok {
			pn = int64(vf)
		}
		proto, _ := m["protocol"].(string)
		if proto == "" {
			proto = "TCP"
		}
		if pn > 0 {
			portLabels = append(portLabels, fmt.Sprintf("%d/%s", pn, proto))
		}
	}
	switch {
	case readyCount > 0:
		item.Status = "Ready"
	case len(eps) > 0:
		item.Status = "NotReady"
	default:
		item.Status = "Empty"
	}
	item.Summary = map[string]any{
		"addressType":    addressType,
		"endpointsCount": len(eps),
		"readyCount":     readyCount,
		"ports":          portLabels,
	}
}

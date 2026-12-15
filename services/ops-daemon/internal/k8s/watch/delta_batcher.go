// Package watch implements the ref-counted DynamicSharedInformer multiplexer,
// 50-100ms delta batching with bounded backpressure, CRD discovery, and
// CompactItem projections for Navis Kubernetes resources.
package watch

import (
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
)

const (
	// DefaultBatchWindow merges watch events over 75ms (within the 50-100ms spec).
	DefaultBatchWindow = 75 * time.Millisecond
	// DefaultMaxItemsPerFrame caps items per emitted WatchDelta frame.
	DefaultMaxItemsPerFrame = 500
	// DefaultDeltaChannelCap bounds the per-subscriber WatchDelta channel.
	DefaultDeltaChannelCap = 256
)

// BatcherOptions configures a DeltaBatcher instance.
type BatcherOptions struct {
	Window           time.Duration
	MaxItemsPerFrame int
	ChannelCap       int
}

func (o BatcherOptions) withDefaults() BatcherOptions {
	if o.Window <= 0 {
		o.Window = DefaultBatchWindow
	}
	if o.MaxItemsPerFrame <= 0 {
		o.MaxItemsPerFrame = DefaultMaxItemsPerFrame
	}
	if o.ChannelCap <= 0 {
		o.ChannelCap = DefaultDeltaChannelCap
	}
	return o
}

// DeltaBatcher coalesces ADDED/MODIFIED/DELETED CompactItem events over a
// 50-100ms window into bounded WatchDelta frames, emitting relist_required +
// backpressure when the bounded output channel overflows.
type DeltaBatcher struct {
	opts BatcherOptions
	out  chan types.WatchDelta

	mu           sync.Mutex
	added        map[string]types.CompactItem
	modified     map[string]types.CompactItem
	deleted      map[string]bool
	pendingRelist string
	closed       bool

	seq          atomic.Int64
	droppedCount atomic.Int64

	wakeCh chan struct{}
	stopCh chan struct{}
	wg     sync.WaitGroup
}

// NewDeltaBatcher creates and starts a DeltaBatcher goroutine.
func NewDeltaBatcher(opts BatcherOptions) *DeltaBatcher {
	o := opts.withDefaults()
	b := &DeltaBatcher{
		opts:     o,
		out:      make(chan types.WatchDelta, o.ChannelCap),
		added:    make(map[string]types.CompactItem),
		modified: make(map[string]types.CompactItem),
		deleted:  make(map[string]bool),
		wakeCh:   make(chan struct{}, 1),
		stopCh:   make(chan struct{}),
	}
	b.wg.Add(1)
	go b.run()
	return b
}

// Channel returns the consumer read-only WatchDelta channel.
func (b *DeltaBatcher) Channel() <-chan types.WatchDelta {
	return b.out
}

// DroppedCount returns the total number of items/frames dropped due to channel backpressure.
func (b *DeltaBatcher) DroppedCount() int64 {
	return b.droppedCount.Load()
}

// EnqueueAdded records an ADDED item in the current batch window.
func (b *DeltaBatcher) EnqueueAdded(item types.CompactItem) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return
	}
	uid := item.UID
	if uid == "" {
		uid = item.Namespace + "/" + item.Name
	}
	if b.deleted[uid] {
		delete(b.deleted, uid)
		b.modified[uid] = item
	} else {
		delete(b.modified, uid)
		b.added[uid] = item
	}
	b.signalWake()
}

// EnqueueModified records a MODIFIED item in the current batch window.
func (b *DeltaBatcher) EnqueueModified(item types.CompactItem) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return
	}
	uid := item.UID
	if uid == "" {
		uid = item.Namespace + "/" + item.Name
	}
	if _, wasAdded := b.added[uid]; wasAdded {
		b.added[uid] = item
	} else {
		delete(b.deleted, uid)
		b.modified[uid] = item
	}
	b.signalWake()
}

// EnqueueDeleted records a DELETED UID in the current batch window.
func (b *DeltaBatcher) EnqueueDeleted(uid string) {
	if uid == "" {
		return
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return
	}
	if _, wasAdded := b.added[uid]; wasAdded {
		// Added and deleted before ever being flushed -> net no-op.
		delete(b.added, uid)
		return
	}
	delete(b.modified, uid)
	b.deleted[uid] = true
	b.signalWake()
}

// EmitRelistRequired clears pending incremental deltas and emits a relist_required
// control frame with the specified reason (e.g., "410_gone" or "backpressure").
func (b *DeltaBatcher) EmitRelistRequired(reason string) {
	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		return
	}
	b.added = make(map[string]types.CompactItem)
	b.modified = make(map[string]types.CompactItem)
	b.deleted = make(map[string]bool)
	b.pendingRelist = reason
	b.mu.Unlock()
	b.signalWake()
}

// Close stops the batcher goroutine and closes its output channel.
func (b *DeltaBatcher) Close() {
	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		return
	}
	b.closed = true
	close(b.stopCh)
	b.mu.Unlock()

	b.wg.Wait()
	close(b.out)
}

func (b *DeltaBatcher) signalWake() {
	select {
	case b.wakeCh <- struct{}{}:
	default:
	}
}

func (b *DeltaBatcher) run() {
	defer b.wg.Done()

	timer := time.NewTimer(b.opts.Window)
	if !timer.Stop() {
		select {
		case <-timer.C:
		default:
		}
	}
	timerActive := false

	for {
		select {
		case <-b.stopCh:
			if timerActive {
				timer.Stop()
			}
			return
		case <-b.wakeCh:
			b.mu.Lock()
			hasRelist := b.pendingRelist != ""
			b.mu.Unlock()
			if hasRelist {
				if timerActive {
					timer.Stop()
					timerActive = false
				}
				b.flush()
				continue
			}
			if !timerActive {
				timer.Reset(b.opts.Window)
				timerActive = true
			}
		case <-timer.C:
			timerActive = false
			b.flush()
		}
	}
}

func (b *DeltaBatcher) flush() {
	b.mu.Lock()
	if b.closed {
		b.mu.Unlock()
		return
	}
	if b.pendingRelist != "" {
		reason := b.pendingRelist
		b.pendingRelist = ""
		b.added = make(map[string]types.CompactItem)
		b.modified = make(map[string]types.CompactItem)
		b.deleted = make(map[string]bool)
		b.mu.Unlock()

		b.sendWithBackpressure(types.WatchDelta{
			Seq:            b.seq.Add(1),
			Added:          []types.CompactItem{},
			Modified:       []types.CompactItem{},
			DeletedUIDs:    []string{},
			RelistRequired: true,
			Reason:         reason,
		})
		return
	}

	if len(b.added) == 0 && len(b.modified) == 0 && len(b.deleted) == 0 {
		b.mu.Unlock()
		return
	}

	added := mapToSortedItems(b.added)
	modified := mapToSortedItems(b.modified)
	deleted := mapKeysSorted(b.deleted)

	b.added = make(map[string]types.CompactItem)
	b.modified = make(map[string]types.CompactItem)
	b.deleted = make(map[string]bool)
	b.mu.Unlock()

	frames := chunkWatchDeltas(added, modified, deleted, b.opts.MaxItemsPerFrame, &b.seq)
	for _, f := range frames {
		if !b.sendWithBackpressure(f) {
			break
		}
	}
}

func (b *DeltaBatcher) sendWithBackpressure(frame types.WatchDelta) bool {
	select {
	case b.out <- frame:
		return true
	default:
		// Bounded channel overflow: drop redundant queued deltas, record dropped count,
		// and enqueue a relist_required + backpressure control frame.
		drainedItems := int64(len(frame.Added) + len(frame.Modified) + len(frame.DeletedUIDs))
		for {
			select {
			case old := <-b.out:
				drainedItems += int64(len(old.Added) + len(old.Modified) + len(old.DeletedUIDs))
				if drainedItems == 0 {
					drainedItems = 1
				}
			default:
				goto drained
			}
		}
	drained:
		if drainedItems == 0 {
			drainedItems = 1
		}
		b.droppedCount.Add(drainedItems)
		relistFrame := types.WatchDelta{
			Seq:            b.seq.Add(1),
			Added:          []types.CompactItem{},
			Modified:       []types.CompactItem{},
			DeletedUIDs:    []string{},
			RelistRequired: true,
			Reason:         "backpressure",
		}
		select {
		case b.out <- relistFrame:
		default:
		}
		return false
	}
}

func mapToSortedItems(m map[string]types.CompactItem) []types.CompactItem {
	if len(m) == 0 {
		return nil
	}
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	out := make([]types.CompactItem, 0, len(keys))
	for _, k := range keys {
		out = append(out, m[k])
	}
	return out
}

func mapKeysSorted(m map[string]bool) []string {
	if len(m) == 0 {
		return nil
	}
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func chunkWatchDeltas(
	added []types.CompactItem,
	modified []types.CompactItem,
	deleted []string,
	maxPerFrame int,
	seq *atomic.Int64,
) []types.WatchDelta {
	var frames []types.WatchDelta
	ai, mi, di := 0, 0, 0
	for ai < len(added) || mi < len(modified) || di < len(deleted) {
		rem := maxPerFrame
		var fAdded, fMod []types.CompactItem
		var fDel []string

		if ai < len(added) && rem > 0 {
			take := min(rem, len(added)-ai)
			fAdded = added[ai : ai+take]
			ai += take
			rem -= take
		}
		if mi < len(modified) && rem > 0 {
			take := min(rem, len(modified)-mi)
			fMod = modified[mi : mi+take]
			mi += take
			rem -= take
		}
		if di < len(deleted) && rem > 0 {
			take := min(rem, len(deleted)-di)
			fDel = deleted[di : di+take]
			di += take
		}
		if fAdded == nil {
			fAdded = []types.CompactItem{}
		}
		if fMod == nil {
			fMod = []types.CompactItem{}
		}
		if fDel == nil {
			fDel = []string{}
		}
		frames = append(frames, types.WatchDelta{
			Seq:         seq.Add(1),
			Added:       fAdded,
			Modified:    fMod,
			DeletedUIDs: fDel,
		})
	}
	return frames
}

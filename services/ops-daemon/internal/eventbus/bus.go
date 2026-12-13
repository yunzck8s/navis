// Package eventbus provides an in-process pub/sub event bus that fans out
// real-time daemon events to authenticated WebSocket clients and tests.
package eventbus

import (
	"sync"
	"time"
)

// Event types emitted by navis-ops-daemon over WebSocket (/ws).
const (
	EventApprovalRequested = "approval.requested"
	EventApprovalDecided   = "approval.decided"
	EventScheduleFired     = "schedule.fired"
	EventUsageRecorded     = "usage.recorded"
	EventSessionUpdated    = "session.updated"
	EventAuditLogged       = "audit.logged"
)

// Event is the JSON envelope pushed to WebSocket subscribers.
type Event struct {
	Type      string `json:"type"`
	SessionID string `json:"sessionId,omitempty"`
	Timestamp int64  `json:"timestamp"`
	Payload   any    `json:"payload,omitempty"`
}

// Bus broadcasts events to all active subscribers without blocking publishers.
type Bus struct {
	mu     sync.RWMutex
	nextID int
	subs   map[int]chan Event
}

// New creates a new EventBus.
func New() *Bus {
	return &Bus{subs: make(map[int]chan Event)}
}

// Subscribe registers a buffered event channel and returns an unsubscribe func.
func (b *Bus) Subscribe(buffer int) (<-chan Event, func()) {
	if buffer <= 0 {
		buffer = 64
	}
	ch := make(chan Event, buffer)
	b.mu.Lock()
	id := b.nextID
	b.nextID++
	b.subs[id] = ch
	b.mu.Unlock()

	var once sync.Once
	unsub := func() {
		once.Do(func() {
			b.mu.Lock()
			if c, ok := b.subs[id]; ok {
				delete(b.subs, id)
				close(c)
			}
			b.mu.Unlock()
		})
	}
	return ch, unsub
}

// Publish emits an event to all current subscribers. Slow subscribers drop the
// event rather than stalling core daemon operations.
func (b *Bus) Publish(ev Event) {
	if ev.Timestamp == 0 {
		ev.Timestamp = time.Now().UnixMilli()
	}
	b.mu.RLock()
	defer b.mu.RUnlock()
	for _, ch := range b.subs {
		select {
		case ch <- ev:
		default:
		}
	}
}

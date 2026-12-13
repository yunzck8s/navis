package fsguard

import (
	"fmt"
	"net"
	"strings"
	"sync"
	"time"

	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

// EventSocketEmitter streams vmproto.EventFSDeleteBlocked notifications over a
// Unix domain socket (default) or TCP endpoint ("tcp://host:port").
type EventSocketEmitter struct {
	network string
	address string
	timeout time.Duration

	mu     sync.Mutex
	conn   net.Conn
	writer *vmproto.FrameWriter
}

// NewEventSocketEmitter parses endpoint (either "tcp://host:port", "unix:///path",
// or a plain Unix socket path) and returns a reusable emitter.
func NewEventSocketEmitter(endpoint string) (*EventSocketEmitter, error) {
	endpoint = strings.TrimSpace(endpoint)
	if endpoint == "" {
		return nil, fmt.Errorf("fsguard: empty event socket endpoint")
	}

	network := "unix"
	addr := endpoint
	switch {
	case strings.HasPrefix(endpoint, "tcp://"):
		network = "tcp"
		addr = strings.TrimPrefix(endpoint, "tcp://")
	case strings.HasPrefix(endpoint, "unix://"):
		network = "unix"
		addr = strings.TrimPrefix(endpoint, "unix://")
	}
	if addr == "" {
		return nil, fmt.Errorf("fsguard: invalid event socket endpoint %q", endpoint)
	}

	return &EventSocketEmitter{
		network: network,
		address: addr,
		timeout: 2 * time.Second,
	}, nil
}

// Emit sends a length-prefixed JSON-RPC 2.0 fs_delete_blocked notification.
// It reconnects lazily if the previous connection closed.
func (em *EventSocketEmitter) Emit(ev vmproto.FSDeleteBlockedEvent) error {
	msg, err := vmproto.NewNotification(vmproto.EventFSDeleteBlocked, ev)
	if err != nil {
		return err
	}

	em.mu.Lock()
	defer em.mu.Unlock()

	if err := em.ensureConnectedLocked(); err != nil {
		return err
	}
	if err := em.writer.WriteMessage(msg); err != nil {
		// Retry once on a fresh connection in case the listener restarted.
		em.closeLocked()
		if dialErr := em.ensureConnectedLocked(); dialErr != nil {
			return err
		}
		return em.writer.WriteMessage(msg)
	}
	return nil
}

func (em *EventSocketEmitter) ensureConnectedLocked() error {
	if em.conn != nil && em.writer != nil {
		return nil
	}
	c, err := net.DialTimeout(em.network, em.address, em.timeout)
	if err != nil {
		return err
	}
	em.conn = c
	em.writer = vmproto.NewFrameWriter(c)
	return nil
}

func (em *EventSocketEmitter) closeLocked() {
	if em.conn != nil {
		_ = em.conn.Close()
		em.conn = nil
	}
	em.writer = nil
}

// Close closes any active socket connection.
func (em *EventSocketEmitter) Close() error {
	em.mu.Lock()
	defer em.mu.Unlock()
	if em.conn == nil {
		return nil
	}
	err := em.conn.Close()
	em.conn = nil
	em.writer = nil
	return err
}

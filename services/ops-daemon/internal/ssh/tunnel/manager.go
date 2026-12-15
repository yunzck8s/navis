// Package tunnel implements Local (-L), Remote (-R), and Dynamic SOCKS5 (-D)
// SSH port forwarding over multiplexed connections independent of PTY tabs,
// with 1s..30s exponential reconnect and OS-resume recovery (§3.3).
package tunnel

import (
	"context"
	"fmt"
	"net"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/dialer"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

const (
	EventSSHTunnelState = "ssh.tunnel.state"

	defaultMinBackoff = 1 * time.Second
	defaultMaxBackoff = 30 * time.Second
	localDialTimeout  = 10 * time.Second
)

// ConnAcquirer is the minimal interface Manager needs from dialer.HostConnectionManager.
type ConnAcquirer interface {
	Acquire(ctx context.Context, hostID string) (*dialer.ManagedConn, func(), error)
}

// Options tunes reconnect backoff timings (primarily for tests).
type Options struct {
	MinBackoff time.Duration
	MaxBackoff time.Duration
}

// TunnelView matches SshTunnelSchema in packages/ipc-contract/src/sshRuntimeSchemas.ts.
type TunnelView struct {
	ID                string `json:"id"`
	HostID            string `json:"hostId"`
	Name              string `json:"name"`
	Direction         string `json:"direction"` // local | remote | dynamic
	LocalAddr         string `json:"localAddr"`
	LocalPort         int    `json:"localPort"`
	RemoteAddr        string `json:"remoteAddr"`
	RemotePort        int    `json:"remotePort"`
	AutoStart         bool   `json:"autoStart"`
	AutoReconnect     bool   `json:"autoReconnect"`
	Status            string `json:"status"` // stopped | starting | active | reconnecting | error
	ActiveConnections int    `json:"activeConnections"`
	BoundAddr         string `json:"boundAddr,omitempty"`
	Error             string `json:"error,omitempty"`
	CreatedAt         string `json:"createdAt,omitempty"`
	UpdatedAt         string `json:"updatedAt,omitempty"`
}

type activeTunnel struct {
	cfg        store.SSHTunnel
	cancel     context.CancelFunc
	doneCh     chan struct{}
	readyCh    chan error
	readyOnce  sync.Once
	activeConn atomic.Int64

	mu        sync.Mutex
	status    string
	boundAddr string
	boundPort int
	errText   string
	listener  net.Listener
}

func (at *activeTunnel) signalReady(err error) {
	at.readyOnce.Do(func() {
		at.readyCh <- err
	})
}

func (at *activeTunnel) setListener(ln net.Listener) {
	at.mu.Lock()
	at.listener = ln
	if ln != nil && ln.Addr() != nil {
		at.boundAddr = ln.Addr().String()
		if ta, ok := ln.Addr().(*net.TCPAddr); ok {
			at.boundPort = ta.Port
		}
	}
	at.mu.Unlock()
}

func (at *activeTunnel) closeListener() {
	at.mu.Lock()
	ln := at.listener
	at.listener = nil
	at.mu.Unlock()
	if ln != nil {
		_ = ln.Close()
	}
}

// Manager coordinates active SSH tunnels persisted in SQLite ssh_tunnels.
type Manager struct {
	store    *store.Store
	acquirer ConnAcquirer
	bus      *eventbus.Bus
	opts     Options

	mu      sync.Mutex
	running map[string]*activeTunnel
	closed  bool
	wg      sync.WaitGroup
}

// NewManager creates a Tunnel Manager backed by st, acquirer, and bus.
func NewManager(st *store.Store, acquirer ConnAcquirer, bus *eventbus.Bus, opts Options) *Manager {
	if opts.MinBackoff <= 0 {
		opts.MinBackoff = defaultMinBackoff
	}
	if opts.MaxBackoff <= 0 {
		opts.MaxBackoff = defaultMaxBackoff
	}
	return &Manager{
		store:    st,
		acquirer: acquirer,
		bus:      bus,
		opts:     opts,
		running:  make(map[string]*activeTunnel),
	}
}

// ListTunnels merges persisted tunnel specs with live runtime state.
func (m *Manager) ListTunnels(ctx context.Context, hostID string) ([]TunnelView, error) {
	if m.store == nil {
		return []TunnelView{}, nil
	}
	recs, err := m.store.ListSSHTunnels(ctx, hostID)
	if err != nil {
		return nil, err
	}
	out := make([]TunnelView, 0, len(recs))
	for _, rec := range recs {
		out = append(out, m.projectView(rec))
	}
	return out, nil
}

// StartAutoTunnels starts all persisted tunnels with autoStart=true (optionally scoped to hostID).
func (m *Manager) StartAutoTunnels(ctx context.Context, hostID string) {
	if m.store == nil {
		return
	}
	recs, err := m.store.ListSSHTunnels(ctx, hostID)
	if err != nil {
		return
	}
	for _, rec := range recs {
		if !rec.AutoStart {
			continue
		}
		_, _ = m.StartTunnel(ctx, rec.ID)
	}
}

// StartTunnel activates tunnelID and waits briefly for initial bind/startup status.
func (m *Manager) StartTunnel(ctx context.Context, tunnelID string) (TunnelView, error) {
	if m.store == nil {
		return TunnelView{}, types.NewError(types.ErrCodeDaemonDisconnected, "store not configured")
	}
	rec, err := m.store.GetSSHTunnel(ctx, tunnelID)
	if err != nil {
		return TunnelView{}, err
	}
	if err := validateTunnelSpec(rec); err != nil {
		return TunnelView{}, err
	}

	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return TunnelView{}, types.NewError(types.ErrCodeDaemonDisconnected, "tunnel manager is closed")
	}
	if existing, ok := m.running[tunnelID]; ok {
		existing.mu.Lock()
		st := existing.status
		existing.mu.Unlock()
		if st == "active" || st == "starting" || st == "reconnecting" {
			m.mu.Unlock()
			return m.projectView(rec), nil
		}
		existing.cancel()
		delete(m.running, tunnelID)
	}

	runCtx, cancel := context.WithCancel(context.Background())
	at := &activeTunnel{
		cfg:     rec,
		cancel:  cancel,
		doneCh:  make(chan struct{}),
		readyCh: make(chan error, 1),
		status:  "starting",
	}
	m.running[tunnelID] = at
	m.wg.Add(1)
	m.mu.Unlock()

	m.publishAll()
	go m.runTunnelLoop(runCtx, at)

	select {
	case err := <-at.readyCh:
		view := m.projectView(rec)
		if err != nil && !rec.AutoReconnect {
			return view, err
		}
		return view, nil
	case <-ctx.Done():
		return m.projectView(rec), nil
	case <-time.After(10 * time.Second):
		return m.projectView(rec), nil
	}
}

// StopTunnel stops an active or reconnecting tunnel cleanly.
func (m *Manager) StopTunnel(ctx context.Context, tunnelID string) (TunnelView, error) {
	m.mu.Lock()
	at, ok := m.running[tunnelID]
	if ok {
		delete(m.running, tunnelID)
	}
	m.mu.Unlock()

	if ok && at != nil {
		at.cancel()
		at.closeListener()
		<-at.doneCh
	}

	var rec store.SSHTunnel
	if m.store != nil {
		if r, err := m.store.GetSSHTunnel(ctx, tunnelID); err == nil {
			rec = r
		} else {
			rec.ID = tunnelID
		}
	}
	m.publishAll()
	return m.projectView(rec), nil
}

// StopByHost stops all tunnels belonging to hostID (e.g. before host deletion).
func (m *Manager) StopByHost(hostID string) {
	m.mu.Lock()
	var victims []*activeTunnel
	for id, at := range m.running {
		if at.cfg.HostID == hostID {
			victims = append(victims, at)
			delete(m.running, id)
		}
	}
	m.mu.Unlock()

	for _, at := range victims {
		at.cancel()
		at.closeListener()
		<-at.doneCh
	}
	if len(victims) > 0 {
		m.publishAll()
	}
}

// ReestablishAll restarts every currently running tunnel (invoked after OS resume).
func (m *Manager) ReestablishAll() {
	m.mu.Lock()
	ids := make([]string, 0, len(m.running))
	for id, at := range m.running {
		ids = append(ids, id)
		at.cancel()
		at.closeListener()
		delete(m.running, id)
	}
	m.mu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	for _, id := range ids {
		_, _ = m.StartTunnel(ctx, id)
	}
}

// Close stops all active tunnels and waits for goroutines to exit cleanly.
func (m *Manager) Close() {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	m.closed = true
	victims := make([]*activeTunnel, 0, len(m.running))
	for id, at := range m.running {
		victims = append(victims, at)
		delete(m.running, id)
	}
	m.mu.Unlock()

	for _, at := range victims {
		at.cancel()
		at.closeListener()
	}
	m.wg.Wait()
}

func (m *Manager) runTunnelLoop(ctx context.Context, at *activeTunnel) {
	defer m.wg.Done()
	defer close(at.doneCh)
	defer at.closeListener()

	backoff := m.opts.MinBackoff
	for {
		if ctx.Err() != nil {
			at.mu.Lock()
			at.status = "stopped"
			at.errText = ""
			at.mu.Unlock()
			return
		}

		err := m.runTunnelOnce(ctx, at)
		if ctx.Err() != nil {
			at.mu.Lock()
			at.status = "stopped"
			at.errText = ""
			at.mu.Unlock()
			return
		}

		if err == nil {
			backoff = m.opts.MinBackoff
		}

		if !at.cfg.AutoReconnect {
			at.mu.Lock()
			at.status = "error"
			if err != nil {
				at.errText = err.Error()
			}
			at.mu.Unlock()
			at.signalReady(err)
			m.publishAll()
			return
		}

		at.mu.Lock()
		at.status = "reconnecting"
		if err != nil {
			at.errText = err.Error()
		}
		at.mu.Unlock()
		at.signalReady(err)
		m.publishAll()

		timer := time.NewTimer(backoff)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		backoff *= 2
		if backoff > m.opts.MaxBackoff {
			backoff = m.opts.MaxBackoff
		}
	}
}

func (m *Manager) runTunnelOnce(ctx context.Context, at *activeTunnel) error {
	if m.acquirer == nil {
		return types.NewError(types.ErrCodeDaemonDisconnected, "SSH connection manager not configured")
	}
	mc, releaseSSH, err := m.acquirer.Acquire(ctx, at.cfg.HostID)
	if err != nil {
		return err
	}
	defer releaseSSH()

	switch at.cfg.Direction {
	case "local":
		return m.serveLocalForward(ctx, at, mc)
	case "remote":
		return m.serveRemoteForward(ctx, at, mc)
	case "dynamic":
		return m.serveDynamicSOCKS5(ctx, at, mc)
	default:
		return types.NewError(types.ErrCodeInvalid, "unsupported tunnel direction: "+at.cfg.Direction)
	}
}

func (m *Manager) markActive(at *activeTunnel) {
	at.mu.Lock()
	at.status = "active"
	at.errText = ""
	at.mu.Unlock()
	at.signalReady(nil)
	m.publishAll()
}

func (m *Manager) projectView(rec store.SSHTunnel) TunnelView {
	view := TunnelView{
		ID:            rec.ID,
		HostID:        rec.HostID,
		Name:          rec.Name,
		Direction:     rec.Direction,
		LocalAddr:     defaultAddr(rec.LocalAddr),
		LocalPort:     rec.LocalPort,
		RemoteAddr:    rec.RemoteAddr,
		RemotePort:    rec.RemotePort,
		AutoStart:     rec.AutoStart,
		AutoReconnect: rec.AutoReconnect,
		Status:        "stopped",
	}
	if !rec.CreatedAt.IsZero() {
		view.CreatedAt = rec.CreatedAt.UTC().Format(time.RFC3339)
	}
	if !rec.UpdatedAt.IsZero() {
		view.UpdatedAt = rec.UpdatedAt.UTC().Format(time.RFC3339)
	}

	m.mu.Lock()
	at, ok := m.running[rec.ID]
	m.mu.Unlock()
	if ok && at != nil {
		at.mu.Lock()
		view.Status = at.status
		view.Error = at.errText
		view.BoundAddr = at.boundAddr
		if view.LocalPort == 0 && at.boundPort > 0 && (rec.Direction == "local" || rec.Direction == "dynamic") {
			view.LocalPort = at.boundPort
		}
		if view.RemotePort == 0 && at.boundPort > 0 && rec.Direction == "remote" {
			view.RemotePort = at.boundPort
		}
		at.mu.Unlock()
		view.ActiveConnections = int(at.activeConn.Load())
	}
	return view
}

func (m *Manager) publishAll() {
	if m.bus == nil || m.store == nil {
		return
	}
	views, err := m.ListTunnels(context.Background(), "")
	if err != nil {
		return
	}
	m.bus.Publish(eventbus.Event{
		Type: EventSSHTunnelState,
		Payload: map[string]any{
			"type":      "tunnel.updated",
			"tunnels":   views,
			"timestamp": time.Now().UTC().Format(time.RFC3339),
		},
	})
}

func defaultAddr(addr string) string {
	s := strings.TrimSpace(addr)
	if s == "" {
		return "127.0.0.1"
	}
	return s
}

func validateTunnelSpec(t store.SSHTunnel) error {
	if strings.TrimSpace(t.HostID) == "" {
		return types.NewError(types.ErrCodeInvalid, "hostId is required")
	}
	if t.LocalPort < 0 || t.LocalPort > 65535 || t.RemotePort < 0 || t.RemotePort > 65535 {
		return types.NewError(types.ErrCodeInvalid, "tunnel port must be between 0 and 65535")
	}
	switch t.Direction {
	case "local":
		if strings.TrimSpace(t.RemoteAddr) == "" || t.RemotePort <= 0 {
			return types.NewError(types.ErrCodeInvalid, "local tunnel requires remoteAddr and remotePort")
		}
	case "remote":
		if t.LocalPort <= 0 {
			return types.NewError(types.ErrCodeInvalid, "remote tunnel requires localPort")
		}
	case "dynamic":
		// SOCKS5 only needs localAddr:localPort (0 allowed for ephemeral port).
	default:
		return types.NewError(types.ErrCodeInvalid, fmt.Sprintf("invalid tunnel direction %q", t.Direction))
	}
	return nil
}

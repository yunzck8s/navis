// Package dialer implements the pure-Go SSH connection pool, state machine,
// per-host serial dial locks, multi-hop ProxyJump (<=20 hops with DFS cycle
// detection), network proxy traversal, ssh-agent / ForwardAgent, 2FA, and keepalive.
package dialer

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/knownhosts"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/vault"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

const (
	MaxProxyJumpHops         = 20
	defaultHandshakeTimeout  = 20 * time.Second
	defaultIdleEvictTimeout  = 5 * time.Minute
	defaultKeepaliveInterval = 30 * time.Second
	defaultKeepaliveCountMax = 3
	defaultPingTimeout       = 3 * time.Second
	maxPingConcurrency       = 16
)

// Options configures HostConnectionManager timeouts and limits.
type Options struct {
	HandshakeTimeout  time.Duration
	IdleTimeout       time.Duration
	KeepaliveInterval time.Duration
	KeepaliveCountMax int
	Auth2FATimeout    time.Duration
	PingTimeout       time.Duration
}

func (o Options) withDefaults() Options {
	if o.HandshakeTimeout <= 0 {
		o.HandshakeTimeout = defaultHandshakeTimeout
	}
	if o.IdleTimeout <= 0 {
		o.IdleTimeout = defaultIdleEvictTimeout
	}
	if o.KeepaliveInterval <= 0 {
		o.KeepaliveInterval = defaultKeepaliveInterval
	}
	if o.KeepaliveCountMax <= 0 {
		o.KeepaliveCountMax = defaultKeepaliveCountMax
	}
	if o.Auth2FATimeout <= 0 {
		o.Auth2FATimeout = DefaultAuth2FATimeout
	}
	if o.PingTimeout <= 0 {
		o.PingTimeout = defaultPingTimeout
	}
	return o
}

// HostRuntimeState tracks in-memory connection status for a host.
type HostRuntimeState struct {
	Status        types.HostStatus
	StatusMessage string
	LatencyMs     *int64
}

// ManagedConn is a ref-counted established SSH client connection (including any bastion chain).
type ManagedConn struct {
	HostID         string
	Client         *ssh.Client
	AgentForwarded bool
	HopCount       int
	ServerVersion  string
	HostKeyType    string
	HostKeySHA256  string

	hopClients      []*ssh.Client
	closers         []io.Closer
	keepaliveCancel context.CancelFunc

	mu        sync.Mutex
	refCount  int
	idleTimer *time.Timer
	closed    bool
}

func (mc *ManagedConn) closeUnderlying() {
	mc.mu.Lock()
	if mc.closed {
		mc.mu.Unlock()
		return
	}
	mc.closed = true
	if mc.idleTimer != nil {
		mc.idleTimer.Stop()
		mc.idleTimer = nil
	}
	cancel := mc.keepaliveCancel
	client := mc.Client
	hops := mc.hopClients
	closers := mc.closers
	mc.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if client != nil {
		_ = client.Close()
	}
	for i := len(hops) - 1; i >= 0; i-- {
		if hops[i] != nil {
			_ = hops[i].Close()
		}
	}
	for _, c := range closers {
		if c != nil {
			_ = c.Close()
		}
	}
}

// HostConnectionManager manages pooled SSH connections, state transitions, ProxyJump,
// 2FA challenges, keepalive, test probes, and TCP latency pings.
type HostConnectionManager struct {
	store      *store.Store
	vault      *vault.Envelope
	external   *vault.ExternalResolver
	knownHosts *knownhosts.Verifier
	bus        *eventbus.Bus
	opts       Options
	auth2FA    *Auth2FAHub

	mu        sync.Mutex
	hostLocks map[string]*sync.Mutex
	conns     map[string]*ManagedConn
	states    map[string]HostRuntimeState
	closed    bool
}

// NewManager constructs a HostConnectionManager.
func NewManager(
	st *store.Store,
	env *vault.Envelope,
	kh *knownhosts.Verifier,
	bus *eventbus.Bus,
	opts Options,
) *HostConnectionManager {
	o := opts.withDefaults()
	return &HostConnectionManager{
		store:      st,
		vault:      env,
		external:   vault.NewExternalResolver(vault.ExternalOptions{}),
		knownHosts: kh,
		bus:        bus,
		opts:       o,
		auth2FA:    NewAuth2FAHub(o.Auth2FATimeout),
		hostLocks:  make(map[string]*sync.Mutex),
		conns:      make(map[string]*ManagedConn),
		states:     make(map[string]HostRuntimeState),
	}
}

// SetExternalResolver overrides the external credential resolver (primarily for tests).
func (m *HostConnectionManager) SetExternalResolver(r *vault.ExternalResolver) {
	m.mu.Lock()
	m.external = r
	m.mu.Unlock()
}

// SetAuth2FAEmitter wires the callback used to forward keyboard-interactive 2FA prompts to WS clients.
func (m *HostConnectionManager) SetAuth2FAEmitter(fn func(types.Auth2FAPrompt)) {
	m.auth2FA.SetEmitter(fn)
}

// Reply2FA resolves a pending keyboard-interactive 2FA prompt.
func (m *HostConnectionManager) Reply2FA(promptID string, answers []string, cancelled bool) error {
	return m.auth2FA.Reply(promptID, answers, cancelled)
}

// GetHostState returns the current runtime state for hostID (defaults to disconnected).
func (m *HostConnectionManager) GetHostState(hostID string) HostRuntimeState {
	m.mu.Lock()
	defer m.mu.Unlock()
	if st, ok := m.states[hostID]; ok {
		return st
	}
	return HostRuntimeState{Status: types.HostStatusDisconnected}
}

func (m *HostConnectionManager) setState(hostID string, status types.HostStatus, message string) {
	m.mu.Lock()
	cur := m.states[hostID]
	cur.Status = status
	cur.StatusMessage = message
	m.states[hostID] = cur
	m.mu.Unlock()

	if m.bus != nil && hostID != "" {
		m.bus.Publish(eventbus.Event{
			Type: types.EventSSHHostState,
			Payload: types.HostStateEvent{
				HostID:        hostID,
				Status:        status,
				StatusMessage: message,
			},
		})
	}
}

func (m *HostConnectionManager) setLatency(hostID string, latencyMs int64) {
	m.mu.Lock()
	cur := m.states[hostID]
	if cur.Status == "" {
		cur.Status = types.HostStatusDisconnected
	}
	v := latencyMs
	cur.LatencyMs = &v
	m.states[hostID] = cur
	m.mu.Unlock()
}

func (m *HostConnectionManager) getHostLock(hostID string) *sync.Mutex {
	m.mu.Lock()
	defer m.mu.Unlock()
	l, ok := m.hostLocks[hostID]
	if !ok {
		l = &sync.Mutex{}
		m.hostLocks[hostID] = l
	}
	return l
}

// Acquire returns a ref-counted active ManagedConn for hostID, dialing if necessary.
// The caller MUST invoke the returned release function when done using the connection.
func (m *HostConnectionManager) Acquire(ctx context.Context, hostID string) (*ManagedConn, func(), error) {
	if strings.TrimSpace(hostID) == "" {
		return nil, nil, types.NewError(types.ErrCodeInvalid, "hostId is required")
	}

	hl := m.getHostLock(hostID)
	hl.Lock()
	defer hl.Unlock()

	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return nil, nil, types.NewError(types.ErrCodeDaemonDisconnected, "SSH connection manager is closed")
	}
	if existing, ok := m.conns[hostID]; ok {
		existing.mu.Lock()
		if !existing.closed {
			existing.refCount++
			if existing.idleTimer != nil {
				existing.idleTimer.Stop()
				existing.idleTimer = nil
			}
			existing.mu.Unlock()
			m.mu.Unlock()
			return existing, m.makeReleaseFunc(hostID, existing), nil
		}
		existing.mu.Unlock()
		delete(m.conns, hostID)
	}
	m.mu.Unlock()

	hostRec, err := m.store.GetSSHHost(ctx, hostID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, nil, types.NewError(types.ErrCodeNotFound, fmt.Sprintf("SSH host %q not found", hostID))
		}
		return nil, nil, types.WrapError(types.ErrCodeInternal, "load SSH host", err)
	}

	mc, err := m.dialHostRecord(ctx, hostRec, nil, true)
	if err != nil {
		return nil, nil, err
	}

	mc.mu.Lock()
	mc.refCount = 1
	mc.mu.Unlock()

	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		mc.closeUnderlying()
		return nil, nil, types.NewError(types.ErrCodeDaemonDisconnected, "SSH connection manager is closed")
	}
	m.conns[hostID] = mc
	m.mu.Unlock()

	if m.store != nil {
		_ = m.store.UpdateSSHHostStats(context.Background(), hostID, time.Now().UTC())
	}
	m.startKeepalive(hostRec, mc)

	return mc, m.makeReleaseFunc(hostID, mc), nil
}

func (m *HostConnectionManager) makeReleaseFunc(hostID string, mc *ManagedConn) func() {
	var once sync.Once
	return func() {
		once.Do(func() {
			mc.mu.Lock()
			if mc.closed {
				mc.mu.Unlock()
				return
			}
			if mc.refCount > 0 {
				mc.refCount--
			}
			if mc.refCount == 0 {
				mc.idleTimer = time.AfterFunc(m.opts.IdleTimeout, func() {
					m.evictIfIdle(hostID, mc)
				})
			}
			mc.mu.Unlock()
		})
	}
}

func (m *HostConnectionManager) evictIfIdle(hostID string, mc *ManagedConn) {
	mc.mu.Lock()
	if mc.closed || mc.refCount > 0 {
		mc.mu.Unlock()
		return
	}
	mc.mu.Unlock()

	m.mu.Lock()
	if cur, ok := m.conns[hostID]; ok && cur == mc {
		delete(m.conns, hostID)
	}
	m.mu.Unlock()

	mc.closeUnderlying()
	m.setState(hostID, types.HostStatusDisconnected, "idle connection closed")
}

// Disconnect explicitly closes an active connection for hostID.
func (m *HostConnectionManager) Disconnect(hostID string) {
	m.mu.Lock()
	mc, ok := m.conns[hostID]
	if ok {
		delete(m.conns, hostID)
	}
	m.mu.Unlock()

	if mc != nil {
		mc.closeUnderlying()
	}
	m.setState(hostID, types.HostStatusDisconnected, "")
}

// ReestablishAll drops stale connections (e.g. after OS suspend/resume) so subsequent
// operations dial fresh connections cleanly.
func (m *HostConnectionManager) ReestablishAll() {
	m.mu.Lock()
	active := make(map[string]*ManagedConn, len(m.conns))
	for k, v := range m.conns {
		active[k] = v
		delete(m.conns, k)
	}
	m.mu.Unlock()

	for hostID, mc := range active {
		m.setState(hostID, types.HostStatusReconnecting, "reestablishing after network or power change")
		mc.closeUnderlying()
		m.setState(hostID, types.HostStatusDisconnected, "")
	}
}

// Close shuts down all pooled SSH connections cleanly.
func (m *HostConnectionManager) Close() {
	m.mu.Lock()
	if m.closed {
		m.mu.Unlock()
		return
	}
	m.closed = true
	active := make([]*ManagedConn, 0, len(m.conns))
	for k, v := range m.conns {
		active = append(active, v)
		delete(m.conns, k)
	}
	m.mu.Unlock()

	for _, mc := range active {
		mc.closeUnderlying()
	}
	if m.external != nil {
		m.external.Close()
	}
}

func (m *HostConnectionManager) dialHostRecord(
	ctx context.Context,
	target store.SSHHost,
	overrideSecret *types.SecretPayload,
	trackState bool,
) (*ManagedConn, error) {
	if strings.TrimSpace(target.Host) == "" {
		return nil, types.NewError(types.ErrCodeInvalid, "host address is required")
	}

	updateState := func(status types.HostStatus, msg string) {
		if trackState && target.ID != "" {
			m.setState(target.ID, status, msg)
		}
	}

	updateState(types.HostStatusDialing, "")

	chain, err := m.resolveHopChain(ctx, target)
	if err != nil {
		updateState(types.HostStatusUnreachable, err.Error())
		return nil, err
	}

	var (
		hopClients []*ssh.Client
		allClosers []io.Closer
		cleanup    = func() {
			for i := len(hopClients) - 1; i >= 0; i-- {
				_ = hopClients[i].Close()
			}
			for _, c := range allClosers {
				_ = c.Close()
			}
		}
	)

	var (
		finalClient    *ssh.Client
		finalKeyType   string
		finalKeySHA256 string
	)

	for idx, hop := range chain {
		isFinal := idx == len(chain)-1
		var secretOverride *types.SecretPayload
		if isFinal {
			secretOverride = overrideSecret
		}

		hopOpts := decodeHostOptions(hop.OptionsJSON)
		timeout := m.opts.HandshakeTimeout
		if hopOpts.ConnectTimeoutSec > 0 {
			timeout = time.Duration(hopOpts.ConnectTimeoutSec) * time.Second
		}

		port := hop.Port
		if port <= 0 {
			port = 22
		}
		addr := net.JoinHostPort(hop.Host, strconv.Itoa(port))

		var rawConn net.Conn
		if idx == 0 {
			rawConn, err = DialTarget(ctx, addr, hop.ProxyURL, hop.DisableProxy, timeout)
		} else {
			prev := hopClients[idx-1]
			rawConn, err = dialViaBastion(ctx, prev, addr, timeout)
		}
		if err != nil {
			cleanup()
			updateState(types.HostStatusUnreachable, err.Error())
			return nil, err
		}

		client, keyType, keySHA256, authClosers, err := m.handshakeHop(
			ctx, rawConn, addr, hop, hopOpts, secretOverride, timeout, isFinal, updateState,
		)
		allClosers = append(allClosers, authClosers...)
		if err != nil {
			_ = rawConn.Close()
			cleanup()
			if se, ok := types.AsError(err); ok {
				switch se.Code {
				case types.ErrCodeAuthFailed, types.ErrCodeKeyPassphraseRequired, types.ErrCodeVaultLocked:
					updateState(types.HostStatusAuthFailed, se.Message)
				case types.ErrCodeHostKeyMismatch, types.ErrCodeHostKeyUntrusted:
					updateState(types.HostStatusDisconnected, se.Message)
				default:
					updateState(types.HostStatusUnreachable, se.Message)
				}
			} else {
				updateState(types.HostStatusUnreachable, err.Error())
			}
			return nil, err
		}

		if isFinal {
			finalClient = client
			finalKeyType = keyType
			finalKeySHA256 = keySHA256
		} else {
			hopClients = append(hopClients, client)
		}
	}

	agentForwarded := false
	if target.ForwardAgent {
		if closer, err := forwardAgentToClient(finalClient); err == nil {
			allClosers = append(allClosers, closer)
			agentForwarded = true
		}
	}

	updateState(types.HostStatusConnected, "")

	return &ManagedConn{
		HostID:         target.ID,
		Client:         finalClient,
		AgentForwarded: agentForwarded,
		HopCount:       len(chain) - 1,
		ServerVersion:  string(finalClient.ServerVersion()),
		HostKeyType:    finalKeyType,
		HostKeySHA256:  finalKeySHA256,
		hopClients:     hopClients,
		closers:        allClosers,
	}, nil
}

func (m *HostConnectionManager) handshakeHop(
	ctx context.Context,
	rawConn net.Conn,
	addr string,
	hop store.SSHHost,
	hopOpts types.HostOptions,
	overrideSecret *types.SecretPayload,
	timeout time.Duration,
	isFinal bool,
	updateState func(types.HostStatus, string),
) (*ssh.Client, string, string, []io.Closer, error) {
	m.mu.Lock()
	ext := m.external
	m.mu.Unlock()
	mat, err := resolveHostAuthMaterials(ctx, m.store, m.vault, ext, hop, hopOpts, overrideSecret)
	if err != nil {
		return nil, "", "", nil, err
	}

	pd := newPausableDeadline(ctx, rawConn, timeout)
	defer pd.Stop()

	var (
		capturedKeyType   string
		capturedKeySHA256 string
	)

	baseHostKeyCb := ssh.InsecureIgnoreHostKey()
	if m.knownHosts != nil {
		baseHostKeyCb = m.knownHosts.HostKeyCallback(ctx, hop.ID, hop.VerifyHostKey, knownhosts.VerifyHooks{
			OnPromptStart: func(_ types.HostKeyPrompt) {
				pd.Pause()
				if isFinal {
					updateState(types.HostStatusHostKeyVerify, "awaiting host key verification")
				}
			},
			OnPromptFinish: func() {
				pd.Resume()
				if isFinal {
					updateState(types.HostStatusAuthenticating, "")
				}
			},
		})
	}
	wrappedHostKeyCb := func(hostname string, remote net.Addr, key ssh.PublicKey) error {
		capturedKeyType = key.Type()
		capturedKeySHA256 = knownhosts.SHA256Fingerprint(key)
		return baseHostKeyCb(hostname, remote, key)
	}

	authRes, err := buildSSHAuthMethods(ctx, hop.ID, mat, m.auth2FA, Auth2FAHooks{
		OnPromptStart: func(_ types.Auth2FAPrompt) {
			pd.Pause()
			if isFinal {
				updateState(types.HostStatusAwaiting2FA, "awaiting 2FA response")
			}
		},
		OnPromptFinish: func() {
			pd.Resume()
			if isFinal {
				updateState(types.HostStatusAuthenticating, "")
			}
		},
	})
	if err != nil {
		return nil, "", "", nil, err
	}

	username := strings.TrimSpace(hop.Username)
	if username == "" {
		username = "root"
	}

	if isFinal {
		updateState(types.HostStatusAuthenticating, "")
	}

	cfg := &ssh.ClientConfig{
		User:            username,
		Auth:            authRes.methods,
		HostKeyCallback: wrappedHostKeyCb,
		ClientVersion:   "SSH-2.0-NavisSSH",
	}

	c, chans, reqs, err := ssh.NewClientConn(rawConn, addr, cfg)
	if err != nil {
		if pd.TimedOut() {
			return nil, "", "", authRes.closers, types.WrapError(types.ErrCodeTimeout, "SSH handshake timed out", err)
		}
		if se, ok := types.AsError(err); ok {
			return nil, "", "", authRes.closers, se
		}
		low := strings.ToLower(err.Error())
		if strings.Contains(low, "unable to authenticate") || strings.Contains(low, "no supported methods remain") {
			if ext != nil {
				ext.InvalidateHost(hop.ID)
			}
			if authRes.passphraseRequired {
				return nil, "", "", authRes.closers, types.WrapError(types.ErrCodeKeyPassphraseRequired, "private key requires passphrase", err)
			}
			return nil, "", "", authRes.closers, types.WrapError(types.ErrCodeAuthFailed, "SSH authentication failed", err)
		}
		return nil, "", "", authRes.closers, types.WrapError(types.ErrCodeUnreachable, "SSH handshake failed", err)
	}

	return ssh.NewClient(c, chans, reqs), capturedKeyType, capturedKeySHA256, authRes.closers, nil
}

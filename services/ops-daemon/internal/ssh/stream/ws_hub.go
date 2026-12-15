// Package stream implements the authenticated loopback /ws/ssh WebSocket
// multiplexing hub (single-use streamToken + auth.refresh lease renewal,
// 30s/10s ping/pong, 1 MiB read limit, 256-slot outbound queue with
// backpressure frames, PTY / hostkey / 2FA multiplexing, and M2/M3 hooks).
package stream

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

const (
	defaultLeaseTTL      = 15 * time.Minute
	defaultPingInterval  = 30 * time.Second
	defaultPingTimeout   = 10 * time.Second
	defaultWriteTimeout  = 5 * time.Second
	defaultOutboundCap   = 256
	defaultMaxFrameBytes = 1 << 20 // 1 MiB
)

type streamLeaseEntry struct {
	hostID    string
	expiresAt time.Time
}

// WSHub manages short-lived single-use streamToken leases and multiplexes /ws/ssh
// frames across PTY sessions, interactive hostkey/2FA prompts, and M2/M3 extensions.
type WSHub struct {
	pty        types.PTYSessionManager
	knownHosts types.HostKeyDecider
	auth2FA    types.Auth2FAReplier

	leaseTTL     time.Duration
	pingInterval time.Duration
	pingTimeout  time.Duration

	mu              sync.Mutex
	leases          map[string]streamLeaseEntry
	conns           map[*wsSession]struct{}
	monitorHandler  types.MonitorFrameHandler
	transferHandler types.TransferFrameHandler
	zmodemHandler   types.ZmodemFrameHandler
	typingNotifier  func(hostID string)
}

// Option customizes WSHub timings (primarily for tests).
type Option func(*WSHub)

// WithLeaseTTL overrides the default 15-minute streamToken TTL.
func WithLeaseTTL(d time.Duration) Option {
	return func(h *WSHub) {
		if d > 0 {
			h.leaseTTL = d
		}
	}
}

// WithPingConfig overrides ping interval and pong timeout.
func WithPingConfig(interval, timeout time.Duration) Option {
	return func(h *WSHub) {
		if interval > 0 {
			h.pingInterval = interval
		}
		if timeout > 0 {
			h.pingTimeout = timeout
		}
	}
}

// NewWSHub constructs a /ws/ssh WebSocket multiplexing hub.
func NewWSHub(
	ptyMgr types.PTYSessionManager,
	knownHosts types.HostKeyDecider,
	auth2FA types.Auth2FAReplier,
	opts ...Option,
) *WSHub {
	h := &WSHub{
		pty:          ptyMgr,
		knownHosts:   knownHosts,
		auth2FA:      auth2FA,
		leaseTTL:     defaultLeaseTTL,
		pingInterval: defaultPingInterval,
		pingTimeout:  defaultPingTimeout,
		leases:       make(map[string]streamLeaseEntry),
		conns:        make(map[*wsSession]struct{}),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(h)
		}
	}
	return h
}

// SetMonitorHandler plugs M2 XTMON/1 monitor.sub/reset_backoff handling into /ws/ssh.
func (h *WSHub) SetMonitorHandler(handler types.MonitorFrameHandler) {
	h.mu.Lock()
	h.monitorHandler = handler
	h.mu.Unlock()
}

// SetTransferHandler plugs M2 sftp.transfer.* progress and conflict handling into /ws/ssh.
func (h *WSHub) SetTransferHandler(handler types.TransferFrameHandler) {
	h.mu.Lock()
	h.transferHandler = handler
	h.mu.Unlock()
}

// SetZmodemHandler plugs M3 zmodem.decide handling into /ws/ssh.
func (h *WSHub) SetZmodemHandler(handler types.ZmodemFrameHandler) {
	h.mu.Lock()
	h.zmodemHandler = handler
	h.mu.Unlock()
}

// SetTypingNotifier registers a callback invoked on pty.in frames so the monitor
// scheduler can enforce its 1500ms typing-quiet guard (§3.4).
func (h *WSHub) SetTypingNotifier(fn func(hostID string)) {
	h.mu.Lock()
	h.typingNotifier = fn
	h.mu.Unlock()
}

func (h *WSHub) notifyTyping(hostID string) {
	if hostID == "" {
		return
	}
	h.mu.Lock()
	fn := h.typingNotifier
	h.mu.Unlock()
	if fn != nil {
		fn(hostID)
	}
}

// IssueStreamLease mints a single-use 256-bit streamToken with 15-minute TTL for /ws/ssh.
func (h *WSHub) IssueStreamLease(hostID, wsURL string) (types.StreamLease, error) {
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return types.StreamLease{}, err
	}
	token := hex.EncodeToString(raw[:])
	now := time.Now().UTC()
	expiresAt := now.Add(h.leaseTTL)

	h.mu.Lock()
	for k, v := range h.leases {
		if !now.Before(v.expiresAt) {
			delete(h.leases, k)
		}
	}
	h.leases[token] = streamLeaseEntry{
		hostID:    strings.TrimSpace(hostID),
		expiresAt: expiresAt,
	}
	h.mu.Unlock()

	return types.StreamLease{
		WSURL:       wsURL,
		StreamToken: token,
		ExpiresAt:   expiresAt.Format(time.RFC3339),
		HostID:      strings.TrimSpace(hostID),
	}, nil
}

// ValidateStreamTokenWithExpiry consumes a single-use streamToken and returns its
// scoped hostID and expiry if valid.
func (h *WSHub) ValidateStreamTokenWithExpiry(token string) (string, time.Time, bool) {
	if strings.TrimSpace(token) == "" {
		return "", time.Time{}, false
	}
	now := time.Now().UTC()

	h.mu.Lock()
	defer h.mu.Unlock()
	entry, ok := h.leases[token]
	if !ok {
		return "", time.Time{}, false
	}
	delete(h.leases, token)
	if !now.Before(entry.expiresAt) {
		return "", time.Time{}, false
	}
	return entry.hostID, entry.expiresAt, true
}

// BroadcastHostKeyPrompt sends a hostkey.prompt frame to matching active WS sessions.
func (h *WSHub) BroadcastHostKeyPrompt(p types.HostKeyPrompt) {
	frame := types.WsServerFrame{
		Op:             "hostkey.prompt",
		PromptID:       p.PromptID,
		HostID:         p.HostID,
		HostPort:       p.HostPort,
		KeyType:        p.KeyType,
		SHA256:         p.SHA256,
		MD5:            p.MD5,
		Reason:         p.Reason,
		PreviousSHA256: p.PreviousSHA256,
	}
	h.broadcastToHost(p.HostID, frame)
}

// BroadcastAuth2FAPrompt sends an auth2fa.prompt frame to matching active WS sessions.
func (h *WSHub) BroadcastAuth2FAPrompt(p types.Auth2FAPrompt) {
	frame := types.WsServerFrame{
		Op:          "auth2fa.prompt",
		PromptID:    p.PromptID,
		HostID:      p.HostID,
		Name:        p.Name,
		Instruction: p.Instruction,
		Prompts:     p.Prompts,
	}
	h.broadcastToHost(p.HostID, frame)
}

// BroadcastFrame sends a server frame to all sessions matching hostID (or all if hostID == "").
func (h *WSHub) BroadcastFrame(hostID string, frame types.WsServerFrame) {
	h.broadcastToHost(hostID, frame)
}

func (h *WSHub) broadcastToHost(hostID string, frame types.WsServerFrame) {
	h.mu.Lock()
	targets := make([]*wsSession, 0, len(h.conns))
	for sess := range h.conns {
		targets = append(targets, sess)
	}
	h.mu.Unlock()

	for _, sess := range targets {
		sess.mu.Lock()
		scope := sess.scopedHostID
		closed := sess.closed
		sess.mu.Unlock()
		if closed {
			continue
		}
		if scope == "" || hostID == "" || scope == hostID {
			sess.send(frame)
		}
	}
}

// Close closes all active WebSocket sessions and cleans up PTY resources.
func (h *WSHub) Close() {
	h.mu.Lock()
	conns := make([]*wsSession, 0, len(h.conns))
	for c := range h.conns {
		conns = append(conns, c)
	}
	h.mu.Unlock()

	for _, c := range conns {
		c.closeAll()
	}
	if h.pty != nil {
		h.pty.CloseAll()
	}
}

// HandleWS upgrades and serves an authenticated loopback /ws/ssh session.
func (h *WSHub) HandleWS(w http.ResponseWriter, r *http.Request) {
	if !isAllowedWSOrigin(r.Header.Get("Origin")) {
		http.Error(w, "forbidden origin", http.StatusForbidden)
		return
	}

	token := r.URL.Query().Get("token")
	if token == "" {
		token, _ = strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	}
	scopedHostID, expiresAt, ok := h.ValidateStreamTokenWithExpiry(token)
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		InsecureSkipVerify: true, // Origin explicitly verified above via isAllowedWSOrigin
	})
	if err != nil {
		return
	}
	conn.SetReadLimit(defaultMaxFrameBytes)
	defer conn.CloseNow()

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	sess := &wsSession{
		id:           "sshws_" + randomHex(6),
		hub:          h,
		conn:         conn,
		scopedHostID: scopedHostID,
		expiresAt:    expiresAt,
		ctx:          ctx,
		cancel:       cancel,
		outCh:        make(chan outItem, defaultOutboundCap),
		ptyPending:   make(map[string]*pendingPty),
		ptyIDs:       make(map[string]struct{}),
		ptyHostByID:  make(map[string]string),
		monitorSubs:  make(map[string]context.CancelFunc),
		transferSubs: make(map[string]context.CancelFunc),
		writeDone:    make(chan struct{}),
	}

	ttl := time.Until(expiresAt)
	if ttl <= 0 {
		ttl = time.Millisecond
	}
	sess.mu.Lock()
	sess.expiryTimer = time.AfterFunc(ttl, func() {
		sess.closeAll()
	})
	sess.mu.Unlock()

	h.mu.Lock()
	h.conns[sess] = struct{}{}
	h.mu.Unlock()

	defer func() {
		sess.closeAll()
		h.mu.Lock()
		delete(h.conns, sess)
		h.mu.Unlock()
	}()

	go sess.writeLoop()
	go sess.pingLoop(h.pingInterval, h.pingTimeout)

	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		var frame types.WsClientFrame
		if err := json.Unmarshal(data, &frame); err != nil {
			sess.send(types.WsServerFrame{
				Op:      "ssh.error",
				Code:    types.ErrCodeInvalid,
				Message: "malformed JSON frame",
			})
			continue
		}
		sess.dispatch(frame)
	}
}

func isAllowedWSOrigin(origin string) bool {
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	switch strings.ToLower(u.Scheme) {
	case "file", "app":
		return true
	case "http":
		host := strings.ToLower(u.Hostname())
		return host == "127.0.0.1" || host == "localhost"
	default:
		return false
	}
}

func randomHex(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

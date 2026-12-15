package stream

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/k8s/types"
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
	clusterID string
	expiresAt time.Time
}

// WSHub manages short-lived streamToken leases and multiplexes /ws/k8s frames
// across watch, logs, and PTY exec/node-shell streams.
type WSHub struct {
	clients types.ClusterClientProvider
	watcher types.WatchProvider
	logs    *LogStreamer
	exec    *ExecManager

	leaseTTL     time.Duration
	pingInterval time.Duration
	pingTimeout  time.Duration

	mu            sync.Mutex
	leases        map[string]streamLeaseEntry
	conns         map[*wsSession]struct{}
	gvrScopeCache map[string]map[string]bool
}

// NewWSHub constructs a WSHub for /ws/k8s streaming.
func NewWSHub(
	clients types.ClusterClientProvider,
	watcher types.WatchProvider,
	logs *LogStreamer,
	exec *ExecManager,
) *WSHub {
	return &WSHub{
		clients:      clients,
		watcher:      watcher,
		logs:         logs,
		exec:         exec,
		leaseTTL:     defaultLeaseTTL,
		pingInterval: defaultPingInterval,
		pingTimeout:  defaultPingTimeout,
		leases:        make(map[string]streamLeaseEntry),
		conns:         make(map[*wsSession]struct{}),
		gvrScopeCache: make(map[string]map[string]bool),
	}
}

// IssueStreamLease mints a short-lived 15-minute streamToken scoped for /ws/k8s.
func (h *WSHub) IssueStreamLease(clusterID, wsURL string) (types.StreamLease, error) {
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
		clusterID: clusterID,
		expiresAt: expiresAt,
	}
	h.mu.Unlock()

	return types.StreamLease{
		WSURL:       wsURL,
		StreamToken: token,
		ExpiresAt:   expiresAt.Format(time.RFC3339),
		ClusterID:   clusterID,
	}, nil
}

// ValidateStreamToken checks whether token exists and has not expired.
func (h *WSHub) ValidateStreamToken(token string) (string, bool) {
	clusterID, _, ok := h.ValidateStreamTokenWithExpiry(token)
	return clusterID, ok
}

// ValidateStreamTokenWithExpiry checks whether token exists and has not expired,
// consumes it (single-use), and returns its scoped clusterID and expiration timestamp.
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
	return entry.clusterID, entry.expiresAt, true
}

// RevokeStreamToken invalidates an issued streamToken immediately.
func (h *WSHub) RevokeStreamToken(token string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, ok := h.leases[token]; !ok {
		return false
	}
	delete(h.leases, token)
	return true
}

// Close terminates all active WebSocket sessions and cleans up Exec/NodeShell resources.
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
	if h.exec != nil {
		h.exec.CloseAll()
	}
}

// HandleWS upgrades and serves an authenticated /ws/k8s WebSocket session.
func (h *WSHub) HandleWS(w http.ResponseWriter, r *http.Request) {
	if !isAllowedWSOrigin(r.Header.Get("Origin")) {
		http.Error(w, "forbidden origin", http.StatusForbidden)
		return
	}

	token := r.URL.Query().Get("token")
	if token == "" {
		token, _ = strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	}
	scopedClusterID, expiresAt, ok := h.ValidateStreamTokenWithExpiry(token)
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		InsecureSkipVerify: true, // Origin validated above via isAllowedWSOrigin (allows file://, app://, loopback)
	})
	if err != nil {
		return
	}
	conn.SetReadLimit(defaultMaxFrameBytes)
	defer conn.CloseNow()

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	sess := &wsSession{
		id:              "ws_" + randomHex(6),
		hub:             h,
		conn:            conn,
		scopedClusterID: scopedClusterID,
		expiresAt:       expiresAt,
		ctx:             ctx,
		cancel:          cancel,
		outCh:           make(chan outItem, defaultOutboundCap),
		watches:         make(map[string]*subEntry),
		logSubs:         make(map[string]*subEntry),
		ptyPending:      make(map[string]*pendingPty),
		ptyIDs:          make(map[string]struct{}),
		writeDone:       make(chan struct{}),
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
				Op:      "watch.error",
				Code:    "invalid_frame",
				Message: "malformed JSON frame",
			})
			continue
		}
		sess.dispatch(frame)
	}
}

type pendingPty struct {
	ready  chan struct{}
	cancel context.CancelFunc
}

type subEntry struct {
	cancel context.CancelFunc
}

type outItem struct {
	frame      types.WsServerFrame
	closeAfter bool
}

type wsSession struct {
	id        string
	hub       *WSHub
	conn      *websocket.Conn
	ctx       context.Context
	cancel    context.CancelFunc
	outCh     chan outItem
	writeDone chan struct{}

	mu              sync.Mutex
	scopedClusterID string
	expiresAt       time.Time
	expiryTimer     *time.Timer
	closed          bool
	watches         map[string]*subEntry
	logSubs         map[string]*subEntry
	ptyPending      map[string]*pendingPty
	ptyIDs          map[string]struct{}
	closeOnce       sync.Once
}

func (s *wsSession) send(frame types.WsServerFrame) {
	select {
	case <-s.ctx.Done():
		return
	case s.outCh <- outItem{frame: frame}:
	default:
		// Outbound queue is full; emit backpressure notice if possible.
		bp := types.WsServerFrame{
			Op:           "backpressure",
			ReqID:        frame.ReqID,
			DroppedCount: 1,
		}
		select {
		case s.outCh <- outItem{frame: bp}:
		default:
		}
	}
}

func (s *wsSession) sendAndClose(frame types.WsServerFrame) {
	select {
	case <-s.ctx.Done():
		go s.closeAll()
	case s.outCh <- outItem{frame: frame, closeAfter: true}:
	default:
		go s.closeAll()
	}
}

func (s *wsSession) writeLoop() {
	defer close(s.writeDone)
	for {
		select {
		case <-s.ctx.Done():
			return
		case item := <-s.outCh:
			b, err := json.Marshal(item.frame)
			if err != nil {
				if item.closeAfter {
					go s.closeAll()
					return
				}
				continue
			}
			wCtx, wCancel := context.WithTimeout(s.ctx, defaultWriteTimeout)
			err = s.conn.Write(wCtx, websocket.MessageText, b)
			wCancel()
			if err != nil {
				s.cancel()
				return
			}
			if item.closeAfter {
				go s.closeAll()
				return
			}
		}
	}
}

func (s *wsSession) pingLoop(interval, timeout time.Duration) {
	if interval <= 0 {
		interval = defaultPingInterval
	}
	if timeout <= 0 {
		timeout = defaultPingTimeout
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()

	for {
		select {
		case <-s.ctx.Done():
			return
		case <-ticker.C:
			pCtx, pCancel := context.WithTimeout(s.ctx, timeout)
			err := s.conn.Ping(pCtx)
			pCancel()
			if err != nil {
				s.cancel()
				return
			}
		}
	}
}

func (s *wsSession) dispatch(frame types.WsClientFrame) {
	s.mu.Lock()
	closed := s.closed
	scopedClusterID := s.scopedClusterID
	s.mu.Unlock()
	if closed {
		return
	}
	if scopedClusterID != "" && frame.ClusterID != "" && frame.ClusterID != scopedClusterID {
		s.send(types.WsServerFrame{
			Op:      "watch.error",
			ReqID:   frame.ReqID,
			Code:    "forbidden_cluster_scope",
			Message: "clusterId does not match stream token scope",
		})
		return
	}
	switch frame.Op {
	case "auth.refresh":
		s.handleAuthRefresh(frame)
	case "sub.watch":
		s.handleSubWatch(frame)
	case "unsub.watch":
		s.handleUnsubWatch(frame.ReqID)
	case "sub.logs":
		s.handleSubLogs(frame)
	case "unsub.logs":
		s.handleUnsubLogs(frame.ReqID)
	case "pty.open":
		s.handlePtyOpen(frame)
	case "pty.in":
		s.handlePtyIn(frame)
	case "pty.resize":
		s.handlePtyResize(frame)
	case "pty.close":
		s.handlePtyClose(frame.ReqID)
	default:
		s.send(types.WsServerFrame{
			Op:      "watch.error",
			ReqID:   frame.ReqID,
			Code:    "unsupported_op",
			Message: "unsupported op: " + frame.Op,
		})
	}
}

func (s *wsSession) handleAuthRefresh(frame types.WsClientFrame) {
	if s.hub == nil {
		s.sendAndClose(types.WsServerFrame{
			Op:      "watch.error",
			ReqID:   frame.ReqID,
			Code:    "unauthorized",
			Message: "stream hub unavailable",
		})
		return
	}
	tokenClusterID, expiresAt, ok := s.hub.ValidateStreamTokenWithExpiry(frame.StreamToken)
	if !ok {
		s.sendAndClose(types.WsServerFrame{
			Op:      "watch.error",
			ReqID:   frame.ReqID,
			Code:    "unauthorized",
			Message: "invalid or expired streamToken",
		})
		return
	}

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	if s.scopedClusterID != "" && tokenClusterID != s.scopedClusterID {
		s.mu.Unlock()
		s.sendAndClose(types.WsServerFrame{
			Op:      "watch.error",
			ReqID:   frame.ReqID,
			Code:    "unauthorized",
			Message: "streamToken cluster scope mismatch",
		})
		return
	}
	if s.scopedClusterID == "" && tokenClusterID != "" {
		s.scopedClusterID = tokenClusterID
	}
	s.expiresAt = expiresAt
	if s.expiryTimer != nil {
		s.expiryTimer.Stop()
	}
	ttl := time.Until(expiresAt)
	if ttl <= 0 {
		ttl = time.Millisecond
	}
	s.expiryTimer = time.AfterFunc(ttl, func() {
		s.closeAll()
	})
	s.mu.Unlock()

	s.send(types.WsServerFrame{
		Op:        "auth.refreshed",
		ReqID:     frame.ReqID,
		ExpiresAt: expiresAt.Format(time.RFC3339),
	})
}

func (s *wsSession) handleSubWatch(frame types.WsClientFrame) {
	if s.hub.watcher == nil {
		s.send(types.WsServerFrame{
			Op:      "watch.error",
			ReqID:   frame.ReqID,
			Code:    "unavailable",
			Message: "watch provider not configured",
		})
		return
	}
	gvr, err := types.ParseGVR(frame.GVR)
	if err != nil {
		s.send(types.WsServerFrame{
			Op:      "watch.error",
			ReqID:   frame.ReqID,
			Code:    "invalid_gvr",
			Message: err.Error(),
		})
		return
	}
	gvr = s.hub.inferNamespacedGVR(s.ctx, frame.ClusterID, gvr, frame.Namespaces)

	// Replace any existing subscription for the same reqId.
	s.handleUnsubWatch(frame.ReqID)

	subCtx, subCancel := context.WithCancel(s.ctx)
	entry := &subEntry{cancel: subCancel}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		subCancel()
		return
	}
	s.watches[frame.ReqID] = entry
	s.mu.Unlock()

	go func() {
		defer func() {
			subCancel()
			s.mu.Lock()
			if cur, ok := s.watches[frame.ReqID]; ok && cur == entry {
				delete(s.watches, frame.ReqID)
			}
			s.mu.Unlock()
		}()

		_, snapshot, rv, deltaCh, unsub, err := s.hub.watcher.Subscribe(subCtx, frame.ClusterID, gvr, frame.Namespaces)
		if err != nil {
			s.send(types.WsServerFrame{
				Op:      "watch.error",
				ReqID:   frame.ReqID,
				Code:    "subscribe_failed",
				Message: err.Error(),
			})
			return
		}
		if unsub != nil {
			defer unsub()
		}

		s.send(types.WsServerFrame{
			Op:              "watch.snapshot",
			ReqID:           frame.ReqID,
			ResourceVersion: rv,
			Items:           snapshot,
		})
		s.send(types.WsServerFrame{
			Op:          "watch.status",
			ReqID:       frame.ReqID,
			WatchState:  "live",
			LastEventAt: time.Now().UTC().Format(time.RFC3339),
		})

		for {
			select {
			case <-subCtx.Done():
				return
			case delta, ok := <-deltaCh:
				if !ok {
					return
				}
				if delta.WatchState != "" {
					s.send(types.WsServerFrame{
						Op:          "watch.status",
						ReqID:       frame.ReqID,
						WatchState:  delta.WatchState,
						Attempt:     delta.Attempt,
						Reason:      delta.Reason,
						LastEventAt: delta.LastEventAt,
					})
					continue
				}
				if delta.RelistRequired {
					s.send(types.WsServerFrame{
						Op:     "watch.relist_required",
						ReqID:  frame.ReqID,
						Reason: delta.Reason,
					})
					continue
				}
				s.send(types.WsServerFrame{
					Op:          "watch.delta",
					ReqID:       frame.ReqID,
					Seq:         delta.Seq,
					Added:       delta.Added,
					Modified:    delta.Modified,
					DeletedUIDs: delta.DeletedUIDs,
				})
			}
		}
	}()
}

func (s *wsSession) handleUnsubWatch(reqID string) {
	s.mu.Lock()
	entry, ok := s.watches[reqID]
	if ok {
		delete(s.watches, reqID)
	}
	s.mu.Unlock()
	if ok && entry != nil && entry.cancel != nil {
		entry.cancel()
	}
}

func (s *wsSession) handleSubLogs(frame types.WsClientFrame) {
	if s.hub.logs == nil {
		s.send(types.WsServerFrame{
			Op:      "watch.error",
			ReqID:   frame.ReqID,
			Code:    "unavailable",
			Message: "log streamer not configured",
		})
		return
	}

	s.handleUnsubLogs(frame.ReqID)

	subCtx, subCancel := context.WithCancel(s.ctx)
	entry := &subEntry{cancel: subCancel}
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		subCancel()
		return
	}
	s.logSubs[frame.ReqID] = entry
	s.mu.Unlock()

	go func() {
		defer func() {
			subCancel()
			s.mu.Lock()
			if cur, ok := s.logSubs[frame.ReqID]; ok && cur == entry {
				delete(s.logSubs, frame.ReqID)
			}
			s.mu.Unlock()
		}()

		err := s.hub.logs.Stream(subCtx, LogStreamOptions{
			ClusterID:    frame.ClusterID,
			Namespace:    frame.Namespace,
			Pod:          frame.Pod,
			Containers:   frame.Containers,
			Follow:       frame.Follow,
			Previous:     frame.Previous,
			TailLines:    frame.TailLines,
			SinceSeconds: frame.SinceSeconds,
			Timestamps:   false,
		}, func(entries []types.LogEntry) error {
			s.send(types.WsServerFrame{
				Op:      "log.chunk",
				ReqID:   frame.ReqID,
				Entries: entries,
			})
			return nil
		})
		if err != nil && !errors.Is(err, context.Canceled) && subCtx.Err() == nil {
			s.send(types.WsServerFrame{
				Op:      "watch.error",
				ReqID:   frame.ReqID,
				Code:    "logs_error",
				Message: err.Error(),
			})
		}
	}()
}

func (s *wsSession) handleUnsubLogs(reqID string) {
	s.mu.Lock()
	entry, ok := s.logSubs[reqID]
	if ok {
		delete(s.logSubs, reqID)
	}
	s.mu.Unlock()
	if ok && entry != nil && entry.cancel != nil {
		entry.cancel()
	}
}

func (s *wsSession) ptySessionID(reqID string) string {
	return s.id + ":" + reqID
}

func (s *wsSession) handlePtyOpen(frame types.WsClientFrame) {
	if s.hub.exec == nil {
		code := 1
		s.send(types.WsServerFrame{
			Op:       "pty.exit",
			ReqID:    frame.ReqID,
			ExitCode: &code,
			Reason:   "exec manager not configured",
		})
		return
	}

	ptyID := s.ptySessionID(frame.ReqID)
	openCtx, openCancel := context.WithCancel(s.ctx)
	pend := &pendingPty{
		ready:  make(chan struct{}),
		cancel: openCancel,
	}

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		openCancel()
		return
	}
	if prev, ok := s.ptyPending[ptyID]; ok {
		prev.cancel()
	}
	s.ptyPending[ptyID] = pend
	s.ptyIDs[ptyID] = struct{}{}
	s.mu.Unlock()

	var nodeShellImage, pullSecret string
	if s.hub.clients != nil {
		if prefs, ok := s.hub.clients.GetClusterPrefs(frame.ClusterID); ok {
			nodeShellImage = strings.TrimSpace(prefs.NodeShellImage)
			if prefs.CustomLabels != nil {
				pullSecret = strings.TrimSpace(prefs.CustomLabels["navis.io/node-shell-pull-secret"])
			}
		}
	}
	if img := strings.TrimSpace(frame.NodeShellImage); img != "" {
		nodeShellImage = img
	}

	go func() {
		_, err := s.hub.exec.OpenPTY(openCtx, PtyOpenRequest{
			SessionID:  ptyID,
			Kind:       frame.Kind,
			ClusterID:  frame.ClusterID,
			Namespace:  frame.Namespace,
			Pod:        frame.Pod,
			Container:  frame.Container,
			NodeName:   frame.NodeName,
			Shell:      frame.Shell,
			Cols:       frame.Cols,
			Rows:       frame.Rows,
			Image:      nodeShellImage,
			PullSecret: pullSecret,
		}, PtyCallbacks{
			OnOutput: func(data []byte) {
				s.send(types.WsServerFrame{
					Op:         "pty.out",
					ReqID:      frame.ReqID,
					DataBase64: base64.StdEncoding.EncodeToString(data),
				})
			},
			OnExit: func(exitCode int, reason string) {
				s.mu.Lock()
				delete(s.ptyIDs, ptyID)
				s.mu.Unlock()
				code := exitCode
				s.send(types.WsServerFrame{
					Op:       "pty.exit",
					ReqID:    frame.ReqID,
					ExitCode: &code,
					Reason:   reason,
				})
			},
		})
		s.mu.Lock()
		if cur, ok := s.ptyPending[ptyID]; ok && cur == pend {
			delete(s.ptyPending, ptyID)
		}
		s.mu.Unlock()
		close(pend.ready)

		if err != nil {
			openCancel()
			s.mu.Lock()
			delete(s.ptyIDs, ptyID)
			s.mu.Unlock()
			code := 1
			s.send(types.WsServerFrame{
				Op:       "pty.exit",
				ReqID:    frame.ReqID,
				ExitCode: &code,
				Reason:   err.Error(),
			})
		}
	}()
}

func (s *wsSession) waitPtyReady(ptyID string) bool {
	s.mu.Lock()
	pend := s.ptyPending[ptyID]
	s.mu.Unlock()
	if pend == nil {
		return true
	}
	select {
	case <-pend.ready:
		return true
	case <-s.ctx.Done():
		return false
	}
}

func (s *wsSession) handlePtyIn(frame types.WsClientFrame) {
	if s.hub.exec == nil || frame.DataBase64 == "" {
		return
	}
	data, err := base64.StdEncoding.DecodeString(frame.DataBase64)
	if err != nil {
		return
	}
	ptyID := s.ptySessionID(frame.ReqID)
	if !s.waitPtyReady(ptyID) {
		return
	}
	_ = s.hub.exec.WriteInput(ptyID, data)
}

func (s *wsSession) handlePtyResize(frame types.WsClientFrame) {
	if s.hub.exec == nil {
		return
	}
	ptyID := s.ptySessionID(frame.ReqID)
	if !s.waitPtyReady(ptyID) {
		return
	}
	_ = s.hub.exec.Resize(ptyID, frame.Cols, frame.Rows)
}

func (s *wsSession) handlePtyClose(reqID string) {
	if s.hub.exec == nil {
		return
	}
	ptyID := s.ptySessionID(reqID)
	s.mu.Lock()
	pend := s.ptyPending[ptyID]
	delete(s.ptyPending, ptyID)
	delete(s.ptyIDs, ptyID)
	s.mu.Unlock()
	if pend != nil {
		pend.cancel()
		select {
		case <-pend.ready:
		case <-s.ctx.Done():
		}
	}
	_ = s.hub.exec.CloseSession(ptyID)
}

func (s *wsSession) closeAll() {
	s.closeOnce.Do(func() {
		s.cancel()

		s.mu.Lock()
		s.closed = true
		if s.expiryTimer != nil {
			s.expiryTimer.Stop()
			s.expiryTimer = nil
		}
		watches := make([]context.CancelFunc, 0, len(s.watches))
		for k, entry := range s.watches {
			if entry != nil && entry.cancel != nil {
				watches = append(watches, entry.cancel)
			}
			delete(s.watches, k)
		}
		logSubs := make([]context.CancelFunc, 0, len(s.logSubs))
		for k, entry := range s.logSubs {
			if entry != nil && entry.cancel != nil {
				logSubs = append(logSubs, entry.cancel)
			}
			delete(s.logSubs, k)
		}
		ptyIDs := make([]string, 0, len(s.ptyIDs))
		for id := range s.ptyIDs {
			ptyIDs = append(ptyIDs, id)
			delete(s.ptyIDs, id)
		}
		s.mu.Unlock()

		for _, fn := range watches {
			if fn != nil {
				fn()
			}
		}
		for _, fn := range logSubs {
			if fn != nil {
				fn()
			}
		}
		if s.hub.exec != nil {
			for _, id := range ptyIDs {
				_ = s.hub.exec.CloseSession(id)
			}
		}
		_ = s.conn.Close(websocket.StatusNormalClosure, "")
	})
}

type crdScopeLookup interface {
	LookupGVRNamespaced(clusterID string, gvr types.GVR) (bool, bool)
}

var knownClusterScopedGVRs = map[string]bool{
	"v1/nodes":                                                          true,
	"v1/namespaces":                                                     true,
	"v1/persistentvolumes":                                              true,
	"v1/componentstatuses":                                              true,
	"storage.k8s.io/v1/storageclasses":                                  true,
	"storage.k8s.io/v1/csidrivers":                                      true,
	"storage.k8s.io/v1/csinodes":                                        true,
	"storage.k8s.io/v1/volumeattachments":                               true,
	"rbac.authorization.k8s.io/v1/clusterroles":                         true,
	"rbac.authorization.k8s.io/v1/clusterrolebindings":                  true,
	"apiextensions.k8s.io/v1/customresourcedefinitions":                 true,
	"networking.k8s.io/v1/ingressclasses":                               true,
	"scheduling.k8s.io/v1/priorityclasses":                              true,
	"admissionregistration.k8s.io/v1/mutatingwebhookconfigurations":     true,
	"admissionregistration.k8s.io/v1/validatingwebhookconfigurations":   true,
	"node.k8s.io/v1/runtimeclasses":                                     true,
	"apiregistration.k8s.io/v1/apiservices":                             true,
	"certificates.k8s.io/v1/certificatesigningrequests":                 true,
	"flowcontrol.apiserver.k8s.io/v1/flowschemas":                       true,
	"flowcontrol.apiserver.k8s.io/v1/prioritylevelconfigurations":       true,
}

var knownNamespacedGVRs = map[string]bool{
	"v1/pods":                                        true,
	"v1/services":                                    true,
	"v1/configmaps":                                  true,
	"v1/secrets":                                     true,
	"v1/persistentvolumeclaims":                      true,
	"v1/events":                                      true,
	"v1/serviceaccounts":                             true,
	"v1/endpoints":                                   true,
	"v1/resourcequotas":                              true,
	"v1/limitranges":                                 true,
	"apps/v1/deployments":                            true,
	"apps/v1/statefulsets":                           true,
	"apps/v1/daemonsets":                             true,
	"apps/v1/replicasets":                            true,
	"batch/v1/jobs":                                  true,
	"batch/v1/cronjobs":                              true,
	"networking.k8s.io/v1/ingresses":                 true,
	"networking.k8s.io/v1/networkpolicies":           true,
	"discovery.k8s.io/v1/endpointslices":             true,
	"autoscaling/v1/horizontalpodautoscalers":        true,
	"autoscaling/v2/horizontalpodautoscalers":        true,
	"policy/v1/poddisruptionbudgets":                 true,
	"rbac.authorization.k8s.io/v1/roles":             true,
	"rbac.authorization.k8s.io/v1/rolebindings":      true,
	"events.k8s.io/v1/events":                        true,
}

func (h *WSHub) inferNamespacedGVR(ctx context.Context, clusterID string, gvr types.GVR, namespaces []string) types.GVR {
	if len(namespaces) > 0 {
		gvr.Namespaced = true
		return gvr
	}
	key := gvr.String()
	if knownClusterScopedGVRs[key] {
		gvr.Namespaced = false
		return gvr
	}
	if knownNamespacedGVRs[key] {
		gvr.Namespaced = true
		return gvr
	}
	if h != nil {
		if lookup, ok := h.watcher.(crdScopeLookup); ok {
			if namespaced, found := lookup.LookupGVRNamespaced(clusterID, gvr); found {
				gvr.Namespaced = namespaced
				return gvr
			}
		}
		if clusterID != "" {
			h.mu.Lock()
			clusterMap := h.gvrScopeCache[clusterID]
			if clusterMap != nil {
				if namespaced, found := clusterMap[key]; found {
					h.mu.Unlock()
					gvr.Namespaced = namespaced
					return gvr
				}
			}
			h.mu.Unlock()

			if h.clients != nil {
				discCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
				_, cs, _, err := h.clients.GetClusterConfig(discCtx, clusterID)
				cancel()
				if err == nil && cs != nil {
					gv := gvr.Version
					if gvr.Group != "" {
						gv = gvr.Group + "/" + gvr.Version
					}
					if resList, dErr := cs.Discovery().ServerResourcesForGroupVersion(gv); dErr == nil && resList != nil {
						h.mu.Lock()
						if h.gvrScopeCache == nil {
							h.gvrScopeCache = make(map[string]map[string]bool)
						}
						if h.gvrScopeCache[clusterID] == nil {
							h.gvrScopeCache[clusterID] = make(map[string]bool)
						}
						for _, r := range resList.APIResources {
							if strings.Contains(r.Name, "/") {
								continue
							}
							rKey := types.GVR{
								Group:    gvr.Group,
								Version:  gvr.Version,
								Resource: r.Name,
							}.String()
							h.gvrScopeCache[clusterID][rKey] = r.Namespaced
						}
						namespaced, found := h.gvrScopeCache[clusterID][key]
						h.mu.Unlock()
						if found {
							gvr.Namespaced = namespaced
							return gvr
						}
					}
				}
			}
		}
	}
	gvr.Namespaced = true
	return gvr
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

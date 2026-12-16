//go:build windows

package pipe

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"sync"
	"sync/atomic"

	"github.com/Microsoft/go-winio"
	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

const (
	// DefaultPipePath is the production Windows Named Pipe path for navis-cowork-svc.
	DefaultPipePath = `\\.\pipe\navis-cowork-svc`

	subscriberQueueSize = 256
)

type queuedEvent struct {
	name    string
	payload any
}

type clientSession struct {
	id       uint64
	conn     net.Conn
	peer     *vmproto.Peer
	identity *PeerIdentity
	token    *ClientToken

	subMu       sync.RWMutex
	subscribed  bool
	eventFilter map[string]bool

	queueMu     sync.Mutex
	queue       []queuedEvent
	queueHead   int
	dataCount   int
	queueClosed bool
	queueNotify chan struct{}

	closeOnce sync.Once
}

// isControlEvent identifies critical lifecycle/security notifications that must
// never be dropped when high-throughput stdout/stderr saturates the data budget.
func isControlEvent(event string) bool {
	switch event {
	case vmproto.EventExit, vmproto.EventFSDeleteBlocked, vmproto.EventVMStateChanged:
		return true
	default:
		return false
	}
}

func (s *clientSession) setSubscription(events []string) {
	s.subMu.Lock()
	defer s.subMu.Unlock()
	s.subscribed = true
	if len(events) == 0 {
		s.eventFilter = nil
		return
	}
	f := make(map[string]bool, len(events))
	for _, ev := range events {
		f[ev] = true
	}
	s.eventFilter = f
}

func (s *clientSession) wantsEvent(event string) bool {
	s.subMu.RLock()
	defer s.subMu.RUnlock()
	if !s.subscribed {
		return false
	}
	if len(s.eventFilter) == 0 {
		return true
	}
	return s.eventFilter[event]
}

func (s *clientSession) enqueueEvent(event string, payload any) {
	if !s.wantsEvent(event) {
		return
	}
	ctrl := isControlEvent(event)

	s.queueMu.Lock()
	if s.queueClosed {
		s.queueMu.Unlock()
		return
	}
	if !ctrl {
		if s.dataCount >= subscriberQueueSize {
			// Drop backpressured stdout/stderr data chunks so slow clients
			// cannot stall broadcast or starve critical control events.
			s.queueMu.Unlock()
			return
		}
		s.dataCount++
	}
	s.queue = append(s.queue, queuedEvent{name: event, payload: payload})
	s.queueMu.Unlock()

	select {
	case s.queueNotify <- struct{}{}:
	default:
	}
}

func (s *clientSession) popEvent() (queuedEvent, bool) {
	s.queueMu.Lock()
	defer s.queueMu.Unlock()
	if s.queueHead >= len(s.queue) {
		s.queue = s.queue[:0]
		s.queueHead = 0
		return queuedEvent{}, false
	}
	ev := s.queue[s.queueHead]
	s.queue[s.queueHead] = queuedEvent{}
	s.queueHead++
	if !isControlEvent(ev.name) && s.dataCount > 0 {
		s.dataCount--
	}
	if s.queueHead >= len(s.queue) {
		s.queue = s.queue[:0]
		s.queueHead = 0
	} else if s.queueHead >= subscriberQueueSize && s.queueHead*2 >= len(s.queue) {
		remaining := copy(s.queue, s.queue[s.queueHead:])
		clear(s.queue[remaining:])
		s.queue = s.queue[:remaining]
		s.queueHead = 0
	}
	return ev, true
}

func (s *clientSession) runEventWriter(done <-chan struct{}) {
	for {
		ev, ok := s.popEvent()
		if !ok {
			select {
			case <-done:
				return
			case <-s.queueNotify:
				continue
			}
		}
		select {
		case <-done:
			return
		default:
		}
		if err := s.peer.Notify(ev.name, ev.payload); err != nil {
			return
		}
	}
}

func (s *clientSession) close() {
	s.closeOnce.Do(func() {
		s.queueMu.Lock()
		s.queueClosed = true
		clear(s.queue)
		s.queue = nil
		s.queueHead = 0
		s.dataCount = 0
		s.queueMu.Unlock()

		if s.peer != nil {
			_ = s.peer.Close()
		} else if s.conn != nil {
			_ = s.conn.Close()
		}
		if s.token != nil {
			_ = s.token.Close()
		}
	})
}

// ServerConfig configures the Named Pipe JSON-RPC 2.0 server.
type ServerConfig struct {
	PipePath           string
	SecurityDescriptor string
	Verifier           PeerVerifier
	Handler            vmproto.Handler
	IdleChecker        *IdleSessionChecker
	Logger             *slog.Logger
	AllowAnyClient     bool
	// OnPeerRejected is an optional hook invoked whenever PeerVerifier rejects a connection.
	OnPeerRejected func(err error)
}

// Server listens on a Windows Named Pipe, authenticates connecting peers, dispatches
// persistent vmproto JSON-RPC 2.0 requests, and fans out subscribed events.
type Server struct {
	cfg           ServerConfig
	logger        *slog.Logger
	listener      net.Listener
	nextSessionID atomic.Uint64
	rejectedCount atomic.Int64

	mu       sync.RWMutex
	sessions map[uint64]*clientSession
	closed   bool

	wg sync.WaitGroup
}

// NewServer constructs a Named Pipe RPC server.
func NewServer(cfg ServerConfig) (*Server, error) {
	if cfg.PipePath == "" {
		cfg.PipePath = DefaultPipePath
	}
	if cfg.Logger == nil {
		cfg.Logger = slog.Default()
	}
	if cfg.Verifier == nil {
		if cfg.AllowAnyClient {
			cfg.Verifier = AllowAnyPeerVerifier{}
		} else {
			v, err := NewStrictPeerVerifier(StrictPolicy{RequireSameUser: true})
			if err != nil {
				return nil, fmt.Errorf("pipe: init strict verifier: %w", err)
			}
			cfg.Verifier = v
		}
	}
	if cfg.SecurityDescriptor == "" {
		sddl, err := BuildDefaultPipeSDDL(cfg.AllowAnyClient)
		if err != nil {
			return nil, fmt.Errorf("pipe: build default SDDL: %w", err)
		}
		cfg.SecurityDescriptor = sddl
	}
	return &Server{
		cfg:      cfg,
		logger:   cfg.Logger,
		sessions: make(map[uint64]*clientSession),
	}, nil
}

// Listen binds the Windows Named Pipe listener without starting the accept loop yet.
func (s *Server) Listen() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.listener != nil {
		return nil
	}
	ln, err := winio.ListenPipe(s.cfg.PipePath, &winio.PipeConfig{
		SecurityDescriptor: s.cfg.SecurityDescriptor,
		MessageMode:        false,
		InputBufferSize:    64 * 1024,
		OutputBufferSize:   64 * 1024,
	})
	if err != nil {
		return fmt.Errorf("pipe: ListenPipe(%s): %w", s.cfg.PipePath, err)
	}
	s.listener = ln
	return nil
}

// Serve listens on the Named Pipe (if not already listening) and accepts client
// connections until ctx is cancelled or Close is called.
func (s *Server) Serve(ctx context.Context) error {
	if err := s.Listen(); err != nil {
		return err
	}

	s.mu.RLock()
	ln := s.listener
	s.mu.RUnlock()

	stopWatch := make(chan struct{})
	defer close(stopWatch)
	go func() {
		select {
		case <-ctx.Done():
			_ = s.Close()
		case <-stopWatch:
		}
	}()

	for {
		conn, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil || errors.Is(err, net.ErrClosed) || errors.Is(err, winio.ErrPipeListenerClosed) {
				s.wg.Wait()
				return nil
			}
			s.logger.Warn("pipe accept error", "err", err)
			continue
		}

		s.wg.Add(1)
		go func(c net.Conn) {
			defer s.wg.Done()
			s.handleConn(ctx, c)
		}(conn)
	}
}

func (s *Server) handleConn(ctx context.Context, conn net.Conn) {
	id, err := s.cfg.Verifier.Verify(ctx, conn)
	if err != nil {
		s.rejectedCount.Add(1)
		s.logger.Warn("rejected unauthorized pipe client", "err", err)
		if s.cfg.OnPeerRejected != nil {
			s.cfg.OnPeerRejected(err)
		}
		_ = conn.Close()
		return
	}

	// Best-effort capture of the caller's Windows token for downstream path ACL checks.
	var callerTok *ClientToken
	if ct, err := GetClientTokenFromConn(conn); err == nil {
		callerTok = ct
	}

	sessID := s.nextSessionID.Add(1)
	sess := &clientSession{
		id:          sessID,
		conn:        conn,
		identity:    id,
		token:       callerTok,
		queueNotify: make(chan struct{}, 1),
	}

	reqCtx := ContextWithPeerIdentity(ctx, id)
	if callerTok != nil && callerTok.Token != 0 {
		reqCtx = ContextWithClientToken(reqCtx, callerTok.Token)
	}

	peer := vmproto.NewPeer(conn, func(callCtx context.Context, method string, params json.RawMessage) (any, error) {
		if s.cfg.IdleChecker != nil {
			s.cfg.IdleChecker.MarkActivity()
		}
		if method == vmproto.MethodSubscribeEvents {
			var sub vmproto.SubscribeEventsParams
			if len(params) > 0 && string(params) != "null" {
				if err := json.Unmarshal(params, &sub); err != nil {
					return nil, &vmproto.RPCError{Code: vmproto.ErrCodeInvalidParams, Message: err.Error()}
				}
			}
			sess.setSubscription(sub.Events)
			return vmproto.SubscribeEventsResult{Subscribed: true}, nil
		}
		if s.cfg.Handler == nil {
			return nil, &vmproto.RPCError{Code: vmproto.ErrCodeMethodNotFound, Message: fmt.Sprintf("method %q not implemented", method)}
		}
		return s.cfg.Handler(callCtx, method, params)
	}, nil)
	sess.peer = peer

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		sess.close()
		return
	}
	s.sessions[sessID] = sess
	s.mu.Unlock()

	if s.cfg.IdleChecker != nil {
		s.cfg.IdleChecker.SessionConnected()
	}

	writerDone := make(chan struct{})
	writerExited := make(chan struct{})
	go func() {
		defer close(writerExited)
		sess.runEventWriter(writerDone)
	}()

	defer func() {
		close(writerDone)
		sess.close()
		<-writerExited
		s.mu.Lock()
		delete(s.sessions, sessID)
		s.mu.Unlock()
		if s.cfg.IdleChecker != nil {
			s.cfg.IdleChecker.SessionDisconnected()
		}
	}()

	if err := peer.Serve(reqCtx); err != nil && !errors.Is(err, context.Canceled) {
		s.logger.Debug("pipe session ended with error", "sessionId", sessID, "pid", id.PID, "err", err)
	}
}

// BroadcastEvent fans out a JSON-RPC notification to all subscribed pipe clients.
func (s *Server) BroadcastEvent(event string, payload any) {
	s.mu.RLock()
	targets := make([]*clientSession, 0, len(s.sessions))
	for _, sess := range s.sessions {
		targets = append(targets, sess)
	}
	s.mu.RUnlock()

	for _, sess := range targets {
		sess.enqueueEvent(event, payload)
	}
}

// ActiveSessions returns the number of currently authenticated pipe clients.
func (s *Server) ActiveSessions() int {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return len(s.sessions)
}

// RejectedCount returns the number of connections rejected by PeerVerifier.
func (s *Server) RejectedCount() int64 {
	return s.rejectedCount.Load()
}

// Close closes the Named Pipe listener and all active client sessions.
func (s *Server) Close() error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	s.closed = true
	ln := s.listener
	sessions := make([]*clientSession, 0, len(s.sessions))
	for _, sess := range s.sessions {
		sessions = append(sessions, sess)
	}
	s.mu.Unlock()

	var err error
	if ln != nil {
		err = ln.Close()
	}
	for _, sess := range sessions {
		sess.close()
	}
	return err
}

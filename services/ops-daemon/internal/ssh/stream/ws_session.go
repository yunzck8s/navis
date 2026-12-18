package stream

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

type pendingPty struct {
	cancel context.CancelFunc
	size   *[2]int
	input  []byte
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

	mu           sync.Mutex
	scopedHostID string
	expiresAt    time.Time
	expiryTimer  *time.Timer
	closed       bool
	ptyPending   map[string]*pendingPty
	ptyIDs       map[string]struct{}
	ptyHostByID  map[string]string
	monitorSubs  map[string]context.CancelFunc
	transferSubs map[string]context.CancelFunc
	closeOnce    sync.Once
}

func (s *wsSession) send(frame types.WsServerFrame) {
	select {
	case <-s.ctx.Done():
		return
	case s.outCh <- outItem{frame: frame}:
	default:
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
	scopedHostID := s.scopedHostID
	s.mu.Unlock()
	if closed {
		return
	}
	if scopedHostID != "" && frame.HostID != "" && frame.HostID != scopedHostID {
		s.send(types.WsServerFrame{
			Op:      "ssh.error",
			ReqID:   frame.ReqID,
			Code:    types.ErrCodePermissionDenied,
			Message: "hostId does not match stream token scope",
		})
		return
	}

	switch frame.Op {
	case "auth.refresh":
		s.handleAuthRefresh(frame)
	case "pty.open":
		s.handlePtyOpen(frame)
	case "pty.in":
		s.handlePtyIn(frame)
	case "pty.resize":
		s.handlePtyResize(frame)
	case "pty.close":
		s.handlePtyClose(frame.ReqID)
	case "hostkey.decide":
		s.handleHostKeyDecide(frame)
	case "auth2fa.reply":
		s.handleAuth2FAReply(frame)
	case "monitor.sub":
		s.handleMonitorSub(frame)
	case "monitor.unsub":
		s.handleMonitorUnsub(frame.ReqID)
	case "monitor.reset_backoff":
		s.handleMonitorResetBackoff(frame)
	case "sftp.transfer.sub":
		s.handleTransferSub(frame)
	case "sftp.transfer.unsub":
		s.handleTransferUnsub(frame.ReqID)
	case "sftp.conflict.decide":
		s.handleTransferConflictDecide(frame)
	case "zmodem.decide":
		s.handleZmodemDecide(frame)
	default:
		s.send(types.WsServerFrame{
			Op:      "ssh.error",
			ReqID:   frame.ReqID,
			Code:    types.ErrCodeInvalid,
			Message: "unsupported op: " + frame.Op,
		})
	}
}

func (s *wsSession) handleAuthRefresh(frame types.WsClientFrame) {
	tokenHostID, expiresAt, ok := s.hub.ValidateStreamTokenWithExpiry(frame.StreamToken)
	if !ok {
		s.sendAndClose(types.WsServerFrame{
			Op:      "ssh.error",
			ReqID:   frame.ReqID,
			Code:    types.ErrCodeAuthFailed,
			Message: "invalid or expired streamToken",
		})
		return
	}

	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	if s.scopedHostID != "" && tokenHostID != s.scopedHostID {
		s.mu.Unlock()
		s.sendAndClose(types.WsServerFrame{
			Op:      "ssh.error",
			ReqID:   frame.ReqID,
			Code:    types.ErrCodeAuthFailed,
			Message: "streamToken host scope mismatch",
		})
		return
	}
	if s.scopedHostID == "" && tokenHostID != "" {
		s.scopedHostID = tokenHostID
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

func (s *wsSession) ptySessionID(reqID string) string {
	return s.id + ":" + reqID
}

func (s *wsSession) handlePtyOpen(frame types.WsClientFrame) {
	if s.hub.pty == nil {
		s.send(types.WsServerFrame{
			Op:      "ssh.error",
			ReqID:   frame.ReqID,
			Code:    types.ErrCodeDaemonDisconnected,
			Message: "PTY manager not configured",
		})
		return
	}
	if strings.TrimSpace(frame.ReqID) == "" || strings.TrimSpace(frame.HostID) == "" {
		s.send(types.WsServerFrame{
			Op:      "ssh.error",
			ReqID:   frame.ReqID,
			Code:    types.ErrCodeInvalid,
			Message: "reqId and hostId are required for pty.open",
		})
		return
	}

	ptyID := s.ptySessionID(frame.ReqID)
	openCtx, openCancel := context.WithCancel(s.ctx)
	pend := &pendingPty{cancel: openCancel}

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
	s.ptyHostByID[ptyID] = frame.HostID
	s.mu.Unlock()

	go func() {
		info, err := s.hub.pty.Open(openCtx, types.PTYOpenRequest{
			SessionID:        ptyID,
			HostID:           frame.HostID,
			Cols:             frame.Cols,
			Rows:             frame.Rows,
			TermType:         frame.TermType,
			InitialCwd:       frame.InitialCwd,
			ShellIntegration: frame.ShellIntegration,
			EnableZmodem:     frame.EnableZmodem,
		}, types.PTYCallbacks{
			OnOutput: func(data []byte) {
				s.send(types.WsServerFrame{
					Op:         "pty.out",
					ReqID:      frame.ReqID,
					DataBase64: base64.StdEncoding.EncodeToString(data),
				})
			},
			OnOSC: func(ev types.OscEvent) {
				s.send(types.WsServerFrame{
					Op:         "pty.osc",
					ReqID:      frame.ReqID,
					Kind:       ev.Kind,
					CWD:        ev.CWD,
					Command:    ev.Command,
					ExitCode:   ev.ExitCode,
					DurationMs: ev.DurationMs,
				})
			},
			OnZmodemOffer: func(offerID, fileName string, sizeBytes int64) {
				s.send(types.WsServerFrame{
					Op:        "zmodem.offer",
					ReqID:     frame.ReqID,
					OfferID:   offerID,
					FileName:  fileName,
					SizeBytes: sizeBytes,
				})
			},
			OnExit: func(exitCode int, reason string) {
				s.mu.Lock()
				delete(s.ptyIDs, ptyID)
				delete(s.ptyHostByID, ptyID)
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

		if err != nil {
			openCancel()
			s.mu.Lock()
			if s.ptyPending[ptyID] != pend {
				s.mu.Unlock()
				return
			}
			delete(s.ptyPending, ptyID)
			delete(s.ptyIDs, ptyID)
			delete(s.ptyHostByID, ptyID)
			s.mu.Unlock()
			errCode := types.ErrCodeUnreachable
			if se, ok := types.AsError(err); ok {
				errCode = se.Code
			}
			s.send(types.WsServerFrame{
				Op:      "ssh.error",
				ReqID:   frame.ReqID,
				Code:    errCode,
				Message: err.Error(),
			})
			exitCode := 1
			s.send(types.WsServerFrame{
				Op:       "pty.exit",
				ReqID:    frame.ReqID,
				ExitCode: &exitCode,
				Reason:   err.Error(),
			})
			return
		}

		if openCtx.Err() != nil {
			_ = s.hub.pty.CloseSession(ptyID)
			return
		}
		s.send(types.WsServerFrame{
			Op:                     "pty.opened",
			ReqID:                  frame.ReqID,
			SessionID:              info.SessionID,
			HostID:                 info.HostID,
			AgentForwarded:         info.AgentForwarded,
			ShellIntegrationActive: info.ShellIntegrationActive,
		})
		s.flushPendingPty(ptyID, pend)
	}()
}

// The WS reader must stay free to dispatch hostkey.decide and auth2fa.reply
// while Open is waiting. Drain early input in order before switching to live I/O.
func (s *wsSession) flushPendingPty(ptyID string, pend *pendingPty) {
	for {
		s.mu.Lock()
		if s.ptyPending[ptyID] != pend {
			s.mu.Unlock()
			return
		}
		size, input := pend.size, pend.input
		if size == nil && len(input) == 0 {
			delete(s.ptyPending, ptyID)
			s.mu.Unlock()
			return
		}
		pend.size, pend.input = nil, nil
		s.mu.Unlock()

		if size != nil {
			_ = s.hub.pty.Resize(ptyID, size[0], size[1])
		}
		if len(input) > 0 {
			_ = s.hub.pty.WriteInput(ptyID, input)
		}
	}
}

func (s *wsSession) handlePtyIn(frame types.WsClientFrame) {
	if s.hub.pty == nil || frame.DataBase64 == "" {
		return
	}
	data, err := base64.StdEncoding.DecodeString(frame.DataBase64)
	if err != nil {
		return
	}
	ptyID := s.ptySessionID(frame.ReqID)
	s.mu.Lock()
	pend := s.ptyPending[ptyID]
	if pend != nil {
		if len(pend.input)+len(data) > defaultMaxFrameBytes {
			s.mu.Unlock()
			s.send(types.WsServerFrame{Op: "backpressure", ReqID: frame.ReqID, DroppedCount: 1})
			return
		}
		pend.input = append(pend.input, data...)
	}
	hostID := s.ptyHostByID[ptyID]
	if hostID == "" {
		hostID = s.scopedHostID
	}
	s.mu.Unlock()
	if hostID != "" {
		s.hub.notifyTyping(hostID)
	}
	if pend == nil {
		_ = s.hub.pty.WriteInput(ptyID, data)
	}
}

func (s *wsSession) handlePtyResize(frame types.WsClientFrame) {
	if s.hub.pty == nil {
		return
	}
	ptyID := s.ptySessionID(frame.ReqID)
	s.mu.Lock()
	if pend := s.ptyPending[ptyID]; pend != nil {
		pend.size = &[2]int{frame.Cols, frame.Rows}
		s.mu.Unlock()
		return
	}
	s.mu.Unlock()
	_ = s.hub.pty.Resize(ptyID, frame.Cols, frame.Rows)
}

func (s *wsSession) handlePtyClose(reqID string) {
	if s.hub.pty == nil {
		return
	}
	ptyID := s.ptySessionID(reqID)
	s.mu.Lock()
	pend := s.ptyPending[ptyID]
	delete(s.ptyPending, ptyID)
	delete(s.ptyIDs, ptyID)
	delete(s.ptyHostByID, ptyID)
	s.mu.Unlock()
	if pend != nil {
		pend.cancel()
	}
	_ = s.hub.pty.CloseSession(ptyID)
}

func (s *wsSession) handleHostKeyDecide(frame types.WsClientFrame) {
	if s.hub.knownHosts == nil {
		s.send(types.WsServerFrame{
			Op:      "ssh.error",
			ReqID:   frame.ReqID,
			Code:    types.ErrCodeDaemonDisconnected,
			Message: "known_hosts verifier not configured",
		})
		return
	}
	if err := s.hub.knownHosts.Decide(frame.PromptID, frame.Decision); err != nil {
		code := types.ErrCodeInvalid
		if se, ok := types.AsError(err); ok {
			code = se.Code
		}
		s.send(types.WsServerFrame{
			Op:      "ssh.error",
			ReqID:   frame.ReqID,
			Code:    code,
			Message: err.Error(),
		})
	}
}

func (s *wsSession) handleAuth2FAReply(frame types.WsClientFrame) {
	if s.hub.auth2FA == nil {
		s.send(types.WsServerFrame{
			Op:      "ssh.error",
			ReqID:   frame.ReqID,
			Code:    types.ErrCodeDaemonDisconnected,
			Message: "2FA handler not configured",
		})
		return
	}
	if err := s.hub.auth2FA.Reply2FA(frame.PromptID, frame.Answers, frame.Cancelled); err != nil {
		code := types.ErrCodeInvalid
		if se, ok := types.AsError(err); ok {
			code = se.Code
		}
		s.send(types.WsServerFrame{
			Op:      "ssh.error",
			ReqID:   frame.ReqID,
			Code:    code,
			Message: err.Error(),
		})
	}
}

func (s *wsSession) handleMonitorSub(frame types.WsClientFrame) {
	s.hub.mu.Lock()
	handler := s.hub.monitorHandler
	s.hub.mu.Unlock()
	if handler == nil {
		s.send(types.WsServerFrame{
			Op:     "monitor.status",
			ReqID:  frame.ReqID,
			HostID: frame.HostID,
			State:  "unavailable",
			Reason: "monitor engine not configured",
		})
		return
	}
	s.handleMonitorUnsub(frame.ReqID)
	subCtx, cancel := context.WithCancel(s.ctx)
	s.mu.Lock()
	s.monitorSubs[frame.ReqID] = cancel
	s.mu.Unlock()
	go func() {
		defer s.handleMonitorUnsub(frame.ReqID)
		if err := handler.HandleSubscribe(subCtx, frame.ReqID, frame.HostID, frame.Sections, frame.IntervalMs, s.send); err != nil && subCtx.Err() == nil {
			s.send(types.WsServerFrame{
				Op:      "ssh.error",
				ReqID:   frame.ReqID,
				Code:    types.ErrCodeInternal,
				Message: err.Error(),
			})
		}
	}()
}

func (s *wsSession) handleMonitorUnsub(reqID string) {
	s.mu.Lock()
	cancel, ok := s.monitorSubs[reqID]
	if ok {
		delete(s.monitorSubs, reqID)
	}
	s.mu.Unlock()
	if ok && cancel != nil {
		cancel()
	}
}

func (s *wsSession) handleMonitorResetBackoff(frame types.WsClientFrame) {
	s.hub.mu.Lock()
	handler := s.hub.monitorHandler
	s.hub.mu.Unlock()
	if handler == nil {
		return
	}
	if err := handler.HandleResetBackoff(s.ctx, frame.HostID); err != nil {
		s.send(types.WsServerFrame{
			Op:      "ssh.error",
			ReqID:   frame.ReqID,
			Code:    types.ErrCodeInternal,
			Message: err.Error(),
		})
	}
}

func (s *wsSession) handleTransferSub(frame types.WsClientFrame) {
	s.hub.mu.Lock()
	handler := s.hub.transferHandler
	s.hub.mu.Unlock()
	if handler == nil {
		return
	}
	s.handleTransferUnsub(frame.ReqID)
	subCtx, cancel := context.WithCancel(s.ctx)
	s.mu.Lock()
	s.transferSubs[frame.ReqID] = cancel
	s.mu.Unlock()
	go func() {
		defer s.handleTransferUnsub(frame.ReqID)
		_ = handler.HandleSubscribe(subCtx, frame.ReqID, frame.HostID, s.send)
	}()
}

func (s *wsSession) handleTransferUnsub(reqID string) {
	s.mu.Lock()
	cancel, ok := s.transferSubs[reqID]
	if ok {
		delete(s.transferSubs, reqID)
	}
	s.mu.Unlock()
	if ok && cancel != nil {
		cancel()
	}
}

func (s *wsSession) handleTransferConflictDecide(frame types.WsClientFrame) {
	s.hub.mu.Lock()
	handler := s.hub.transferHandler
	s.hub.mu.Unlock()
	if handler == nil {
		return
	}
	if err := handler.HandleConflictDecision(frame.ConflictID, frame.Decision, frame.ApplyAll); err != nil {
		s.send(types.WsServerFrame{
			Op:      "ssh.error",
			ReqID:   frame.ReqID,
			Code:    types.ErrCodeInvalid,
			Message: err.Error(),
		})
	}
}

func (s *wsSession) handleZmodemDecide(frame types.WsClientFrame) {
	s.hub.mu.Lock()
	handler := s.hub.zmodemHandler
	s.hub.mu.Unlock()
	if handler == nil {
		return
	}
	if err := handler.HandleDecision(frame.OfferID, frame.Action, frame.TargetDir); err != nil {
		s.send(types.WsServerFrame{
			Op:      "ssh.error",
			ReqID:   frame.ReqID,
			Code:    types.ErrCodeInvalid,
			Message: err.Error(),
		})
	}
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
		ptyIDs := make([]string, 0, len(s.ptyIDs))
		for id := range s.ptyIDs {
			ptyIDs = append(ptyIDs, id)
			delete(s.ptyIDs, id)
		}
		for k := range s.ptyHostByID {
			delete(s.ptyHostByID, k)
		}
		for k, pend := range s.ptyPending {
			if pend != nil && pend.cancel != nil {
				pend.cancel()
			}
			delete(s.ptyPending, k)
		}
		for k, cancel := range s.monitorSubs {
			if cancel != nil {
				cancel()
			}
			delete(s.monitorSubs, k)
		}
		for k, cancel := range s.transferSubs {
			if cancel != nil {
				cancel()
			}
			delete(s.transferSubs, k)
		}
		s.mu.Unlock()

		if s.hub.pty != nil {
			for _, id := range ptyIDs {
				_ = s.hub.pty.CloseSession(id)
			}
		}
		_ = s.conn.Close(websocket.StatusNormalClosure, "")
	})
}

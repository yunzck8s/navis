// Package pty manages interactive SSH PTY shell sessions, window resizing,
// bounded non-blocking stdin write queues, passive OSC 7 CWD extraction, and
// scrollback-preserving reconnect hooks.
package pty

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/dialer"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

const (
	defaultTermType = "xterm-256color"
	defaultCols     = 80
	defaultRows     = 24
	writeQueueCap   = 256
	readBufSize     = 16 * 1024
	maxOSCBufBytes  = 4096
)

// ConnAcquirer is the minimal interface Manager needs from dialer.HostConnectionManager.
type ConnAcquirer interface {
	Acquire(ctx context.Context, hostID string) (*dialer.ManagedConn, func(), error)
}

// Session represents a single active interactive SSH PTY channel.
type Session struct {
	id           string
	hostID       string
	sshSess      *ssh.Session
	stdin        io.WriteCloser
	release      func()
	writeCh      chan []byte
	cancel       context.CancelFunc
	closeOnce    sync.Once
	onExitOnce   sync.Once
	oscNonce     string
	enableZmodem bool
	store        *store.Store
	zmodem       *ZmodemHub

	mu      sync.Mutex
	lastCwd string
	closed  bool
}

// Manager tracks active SSH PTY sessions keyed by sessionId.
type Manager struct {
	acquirer ConnAcquirer
	store    *store.Store
	zmodem   *ZmodemHub

	mu       sync.Mutex
	sessions map[string]*Session
}

// NewManager creates a PTY session manager backed by connMgr.
func NewManager(acquirer ConnAcquirer) *Manager {
	return &Manager{
		acquirer: acquirer,
		zmodem:   NewZmodemHub(),
		sessions: make(map[string]*Session),
	}
}

// SetStore attaches SQLite persistence for OSC 633 command history recording.
func (m *Manager) SetStore(st *store.Store) {
	m.mu.Lock()
	m.store = st
	m.mu.Unlock()
}

// Zmodem returns the Manager's ZMODEM decision hub (implements types.ZmodemFrameHandler).
func (m *Manager) Zmodem() *ZmodemHub {
	return m.zmodem
}

// Open dials (or reuses) the SSH connection for req.HostID, allocates a PTY,
// starts the interactive shell, and streams stdout/stderr and OSC 7 events to cb.
func (m *Manager) Open(ctx context.Context, req types.PTYOpenRequest, cb types.PTYCallbacks) (types.PTYOpenInfo, error) {
	if m.acquirer == nil {
		return types.PTYOpenInfo{}, types.NewError(types.ErrCodeDaemonDisconnected, "SSH connection manager not configured")
	}
	if strings.TrimSpace(req.SessionID) == "" || strings.TrimSpace(req.HostID) == "" {
		return types.PTYOpenInfo{}, types.NewError(types.ErrCodeInvalid, "sessionId and hostId are required")
	}

	mc, release, err := m.acquirer.Acquire(ctx, req.HostID)
	if err != nil {
		return types.PTYOpenInfo{}, err
	}

	sshSess, err := mc.Client.NewSession()
	if err != nil {
		release()
		return types.PTYOpenInfo{}, types.WrapError(types.ErrCodeUnreachable, "open SSH session", err)
	}

	agentForwarded := false
	if mc.AgentForwarded {
		if err := agent.RequestAgentForwarding(sshSess); err == nil {
			agentForwarded = true
		}
	}

	cols := clampDim(req.Cols, defaultCols)
	rows := clampDim(req.Rows, defaultRows)
	termType := strings.TrimSpace(req.TermType)
	if termType == "" {
		termType = defaultTermType
	}

	modes := ssh.TerminalModes{
		ssh.ECHO:          1,
		ssh.TTY_OP_ISPEED: 14400,
		ssh.TTY_OP_OSPEED: 14400,
	}
	if err := sshSess.RequestPty(termType, rows, cols, modes); err != nil {
		_ = sshSess.Close()
		release()
		return types.PTYOpenInfo{}, types.WrapError(types.ErrCodeUnreachable, "request SSH PTY", err)
	}

	stdin, err := sshSess.StdinPipe()
	if err != nil {
		_ = sshSess.Close()
		release()
		return types.PTYOpenInfo{}, types.WrapError(types.ErrCodeInternal, "open PTY stdin pipe", err)
	}
	stdout, err := sshSess.StdoutPipe()
	if err != nil {
		_ = sshSess.Close()
		release()
		return types.PTYOpenInfo{}, types.WrapError(types.ErrCodeInternal, "open PTY stdout pipe", err)
	}
	stderr, err := sshSess.StderrPipe()
	if err != nil {
		_ = sshSess.Close()
		release()
		return types.PTYOpenInfo{}, types.WrapError(types.ErrCodeInternal, "open PTY stderr pipe", err)
	}

	if err := sshSess.Shell(); err != nil {
		_ = sshSess.Close()
		release()
		return types.PTYOpenInfo{}, types.WrapError(types.ErrCodeUnreachable, "start remote shell", err)
	}

	// Optional M3 Shell Integration (OSC 633) — Option A: ONLY stages remote script
	// when explicitly requested via shellIntegration == "enabled".
	var (
		shellIntActive bool
		shellIntPath   string
		oscNonce       string
	)
	if strings.EqualFold(strings.TrimSpace(req.ShellIntegration), "enabled") {
		if stagedPath, sErr := stageShellIntegrationScript(mc.Client); sErr == nil {
			shellIntActive = true
			shellIntPath = stagedPath
			oscNonce = newSessionNonce()
		}
	}

	sessCtx, cancel := context.WithCancel(context.Background())
	m.mu.Lock()
	st := m.store
	zm := m.zmodem
	m.mu.Unlock()

	s := &Session{
		id:           req.SessionID,
		hostID:       req.HostID,
		sshSess:      sshSess,
		stdin:        stdin,
		release:      release,
		writeCh:      make(chan []byte, writeQueueCap),
		cancel:       cancel,
		oscNonce:     oscNonce,
		enableZmodem: req.EnableZmodem,
		store:        st,
		zmodem:       zm,
		lastCwd:      sanitizeCwd(req.InitialCwd),
	}

	m.mu.Lock()
	if prev, exists := m.sessions[req.SessionID]; exists {
		go prev.close()
	}
	m.sessions[req.SessionID] = s
	m.mu.Unlock()

	if shellIntActive && shellIntPath != "" && oscNonce != "" {
		// Leading space keeps bootstrap line out of typical HISTCONTROL=ignorespace history.
		quoted := strings.ReplaceAll(shellIntPath, "'", `'\''`)
		s.enqueueWrite([]byte(fmt.Sprintf(" NAVIS_OSC_NONCE='%s' . '%s' 2>/dev/null\n", oscNonce, quoted)))
	}

	// Optional scrollback-preserving reconnect CWD restore hook.
	if cwd := sanitizeCwd(req.InitialCwd); cwd != "" {
		cmd := fmt.Sprintf("cd -- '%s'\n", strings.ReplaceAll(cwd, "'", `'\''`))
		s.enqueueWrite([]byte(cmd))
	}

	go s.writeLoop(sessCtx)

	var readWG sync.WaitGroup
	readWG.Add(2)
	go func() {
		defer readWG.Done()
		s.readStream(stdout, cb, true)
	}()
	go func() {
		defer readWG.Done()
		s.readStream(stderr, cb, false)
	}()

	go func() {
		waitErr := sshSess.Wait()
		readWG.Wait()

		exitCode := 0
		reason := ""
		if waitErr != nil {
			var exitErr *ssh.ExitError
			if errors.As(waitErr, &exitErr) {
				exitCode = exitErr.ExitStatus()
				reason = exitErr.Error()
			} else if !errors.Is(waitErr, io.EOF) {
				exitCode = 1
				reason = waitErr.Error()
			}
		}

		m.mu.Lock()
		if cur, ok := m.sessions[req.SessionID]; ok && cur == s {
			delete(m.sessions, req.SessionID)
		}
		m.mu.Unlock()

		s.close()
		s.onExitOnce.Do(func() {
			if cb.OnExit != nil {
				cb.OnExit(exitCode, reason)
			}
		})
	}()

	return types.PTYOpenInfo{
		SessionID:              req.SessionID,
		HostID:                 req.HostID,
		AgentForwarded:         agentForwarded,
		ShellIntegrationActive: shellIntActive,
	}, nil
}

// WriteInput enqueues raw terminal input bytes onto the session's non-blocking write queue.
func (m *Manager) WriteInput(sessionID string, data []byte) error {
	if len(data) == 0 {
		return nil
	}
	m.mu.Lock()
	s, ok := m.sessions[sessionID]
	m.mu.Unlock()
	if !ok {
		return types.NewError(types.ErrCodeNotFound, "PTY session not found")
	}
	if !s.enqueueWrite(data) {
		return types.NewError(types.ErrCodeTimeout, "PTY input queue full or closed")
	}
	return nil
}

// Resize sends an SSH window-change request for the active PTY session.
func (m *Manager) Resize(sessionID string, cols, rows int) error {
	m.mu.Lock()
	s, ok := m.sessions[sessionID]
	m.mu.Unlock()
	if !ok {
		return types.NewError(types.ErrCodeNotFound, "PTY session not found")
	}
	c := clampDim(cols, defaultCols)
	r := clampDim(rows, defaultRows)
	return s.sshSess.WindowChange(r, c)
}

// LastCWD returns the last passively extracted OSC 7 working directory for a session.
func (m *Manager) LastCWD(sessionID string) string {
	m.mu.Lock()
	s, ok := m.sessions[sessionID]
	m.mu.Unlock()
	if !ok {
		return ""
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.lastCwd
}

// CloseSession terminates a single PTY session and releases its SSH connection reference.
func (m *Manager) CloseSession(sessionID string) error {
	m.mu.Lock()
	s, ok := m.sessions[sessionID]
	if ok {
		delete(m.sessions, sessionID)
	}
	m.mu.Unlock()
	if !ok {
		return nil
	}
	s.close()
	return nil
}

// CloseAll terminates every active PTY session cleanly.
func (m *Manager) CloseAll() {
	m.mu.Lock()
	all := make([]*Session, 0, len(m.sessions))
	for id, s := range m.sessions {
		all = append(all, s)
		delete(m.sessions, id)
	}
	m.mu.Unlock()
	for _, s := range all {
		s.close()
	}
}

func (s *Session) enqueueWrite(data []byte) bool {
	s.mu.Lock()
	closed := s.closed
	s.mu.Unlock()
	if closed {
		return false
	}
	cp := make([]byte, len(data))
	copy(cp, data)
	select {
	case s.writeCh <- cp:
		return true
	default:
		return false
	}
}

func (s *Session) writeLoop(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case chunk := <-s.writeCh:
			if len(chunk) == 0 {
				continue
			}
			if _, err := s.stdin.Write(chunk); err != nil {
				s.close()
				return
			}
		}
	}
}

func (s *Session) readStream(r io.Reader, cb types.PTYCallbacks, scanOSC bool) {
	buf := make([]byte, readBufSize)
	var oscScanner osc7Scanner
	var osc633 *osc633Scanner
	if scanOSC && s.oscNonce != "" {
		osc633 = newOSC633Scanner(s.oscNonce)
	}
	var zmDetector *zmodemDetector
	if scanOSC && s.enableZmodem {
		zmDetector = &zmodemDetector{}
	}

	for {
		n, err := r.Read(buf)
		if n > 0 {
			chunk := make([]byte, n)
			copy(chunk, buf[:n])
			if cb.OnOutput != nil {
				cb.OnOutput(chunk)
			}
			if scanOSC {
				for _, cwd := range oscScanner.Feed(chunk) {
					s.mu.Lock()
					s.lastCwd = cwd
					s.mu.Unlock()
					if cb.OnOSC != nil {
						cb.OnOSC(types.OscEvent{Kind: "cwd", CWD: cwd})
					}
				}
				if osc633 != nil {
					for _, ev := range osc633.Feed(chunk, time.Now().UTC()) {
						if ev.Kind == "cwd" && ev.CWD != "" {
							s.mu.Lock()
							s.lastCwd = ev.CWD
							s.mu.Unlock()
						}
						if ev.Kind == "cmd_end" {
							recordCommandHistory(s.store, s.hostID, s.id, ev)
						}
						if cb.OnOSC != nil {
							cb.OnOSC(ev)
						}
					}
				}
				if zmDetector != nil && s.zmodem != nil {
					if dir, ok := zmDetector.Feed(chunk, time.Now()); ok {
						offer := s.zmodem.RegisterOffer(s.id, s.hostID, dir, s.enqueueWrite)
						if cb.OnZmodemOffer != nil {
							cb.OnZmodemOffer(offer.OfferID, offer.FileName, offer.SizeBytes)
						}
					}
				}
			}
		}
		if err != nil {
			return
		}
	}
}

func (s *Session) close() {
	s.closeOnce.Do(func() {
		s.mu.Lock()
		s.closed = true
		s.mu.Unlock()

		if s.zmodem != nil {
			s.zmodem.ClearSession(s.id)
		}
		if s.cancel != nil {
			s.cancel()
		}
		if s.stdin != nil {
			_ = s.stdin.Close()
		}
		if s.sshSess != nil {
			_ = s.sshSess.Close()
		}
		if s.release != nil {
			s.release()
		}
	})
}

func clampDim(v, fallback int) int {
	if v <= 0 {
		return fallback
	}
	if v > 1000 {
		return 1000
	}
	return v
}

func sanitizeCwd(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" || strings.ContainsAny(s, "\x00\r\n") {
		return ""
	}
	return s
}

// osc7Scanner passively extracts OSC 7 working directory notifications
// ("\x1b]7;file://<host><path>\x07" or "\x1b]7;file://<host><path>\x1b\\")
// across arbitrary byte chunk boundaries without altering PTY output.
type osc7Scanner struct {
	buf []byte
}

func (o *osc7Scanner) Feed(chunk []byte) []string {
	o.buf = append(o.buf, chunk...)
	if len(o.buf) > maxOSCBufBytes*2 {
		// Retain tail in case an OSC sequence spans the boundary.
		o.buf = append([]byte(nil), o.buf[len(o.buf)-maxOSCBufBytes:]...)
	}

	var cwds []string
	prefix := []byte("\x1b]7;")

	for {
		idx := bytes.Index(o.buf, prefix)
		if idx < 0 {
			// Keep at most len(prefix)-1 trailing bytes for boundary split matching.
			if len(o.buf) >= len(prefix) {
				o.buf = append([]byte(nil), o.buf[len(o.buf)-(len(prefix)-1):]...)
			}
			break
		}
		start := idx + len(prefix)
		rest := o.buf[start:]

		belIdx := bytes.IndexByte(rest, 0x07)
		stIdx := bytes.Index(rest, []byte("\x1b\\"))
		endIdx := -1
		termLen := 0
		switch {
		case belIdx >= 0 && (stIdx < 0 || belIdx < stIdx):
			endIdx = belIdx
			termLen = 1
		case stIdx >= 0:
			endIdx = stIdx
			termLen = 2
		}

		if endIdx < 0 {
			// Incomplete OSC 7 sequence; keep from prefix onwards (bounded).
			if len(o.buf)-idx > maxOSCBufBytes {
				o.buf = nil
			} else {
				o.buf = append([]byte(nil), o.buf[idx:]...)
			}
			break
		}

		rawURI := string(rest[:endIdx])
		o.buf = append([]byte(nil), rest[endIdx+termLen:]...)
		if cwd := parseOSC7URI(rawURI); cwd != "" {
			cwds = append(cwds, cwd)
		}
	}
	return cwds
}

func parseOSC7URI(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	if strings.HasPrefix(raw, "file://") {
		u, err := url.Parse(raw)
		if err != nil {
			return ""
		}
		if decoded, err := url.PathUnescape(u.Path); err == nil && decoded != "" {
			return sanitizeCwd(decoded)
		}
		return sanitizeCwd(u.Path)
	}
	if strings.HasPrefix(raw, "/") {
		return sanitizeCwd(raw)
	}
	return ""
}

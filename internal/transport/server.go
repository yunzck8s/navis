// Package transport is the data plane: a loopback-only WebSocket server for
// high-frequency binary streams (terminals, logs, AI events). It is UI-agnostic
// and must never import Wails.
package transport

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"log"
	"net"
	"net/http"
	"time"

	"github.com/coder/websocket"
)

// TokenParam is the query parameter carrying the session token. Browsers
// cannot set custom headers on WebSocket handshakes, so the token travels in
// the URL; the server only listens on loopback.
const TokenParam = "token"

// StreamFunc serves one authenticated WebSocket connection.
type StreamFunc func(ctx context.Context, conn *websocket.Conn, r *http.Request) error

// Server is the loopback WebSocket data plane.
type Server struct {
	token          string
	originPatterns []string
	mux            *http.ServeMux
	ln             net.Listener
	srv            *http.Server
}

// New creates a server that accepts WebSocket handshakes only from the given
// origin host patterns (path.Match syntax, e.g. "wails.localhost").
func New(originPatterns []string) (*Server, error) {
	buf := make([]byte, 32) // 256-bit session token
	if _, err := rand.Read(buf); err != nil {
		return nil, err
	}
	return &Server{
		token:          hex.EncodeToString(buf),
		originPatterns: originPatterns,
		mux:            http.NewServeMux(),
	}, nil
}

// Token returns the session token. Hand it only to the trusted frontend.
func (s *Server) Token() string { return s.token }

// Handle registers an authenticated WebSocket stream at path.
func (s *Server) Handle(path string, fn StreamFunc) {
	s.mux.HandleFunc(path, func(w http.ResponseWriter, r *http.Request) {
		got := r.URL.Query().Get(TokenParam)
		if subtle.ConstantTimeCompare([]byte(got), []byte(s.token)) != 1 {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		// Accept rejects (403) any Origin whose host doesn't match the patterns.
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{OriginPatterns: s.originPatterns})
		if err != nil {
			log.Printf("transport: rejected %s: %v", path, err)
			return
		}
		defer conn.CloseNow()
		if err := fn(r.Context(), conn, r); err != nil {
			conn.Close(websocket.StatusInternalError, err.Error())
			return
		}
		conn.Close(websocket.StatusNormalClosure, "")
	})
}

// Mount registers a plain HTTP handler (e.g. the MCP endpoint) that performs
// its own authentication.
func (s *Server) Mount(path string, h http.Handler) {
	s.mux.Handle(path, h)
}

// Start listens on a random loopback port and serves in the background.
func (s *Server) Start() error {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	s.ln = ln
	s.srv = &http.Server{Handler: s.mux, ReadHeaderTimeout: 5 * time.Second}
	go func() {
		if err := s.srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("transport: serve: %v", err)
		}
	}()
	return nil
}

// Addr returns the listening address, e.g. "127.0.0.1:53124".
func (s *Server) Addr() string { return s.ln.Addr().String() }

// Shutdown stops the server.
func (s *Server) Shutdown(ctx context.Context) error {
	if s.srv == nil {
		return nil
	}
	return s.srv.Shutdown(ctx)
}

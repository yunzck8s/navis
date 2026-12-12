// Package mcp is Navis' built-in local MCP server: the single entry point
// through which AI harnesses (Claude Code, Codex) act on clusters and hosts.
// It is UI-agnostic and must never import Wails.
package mcp

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"net/http"
	"strings"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"
)

// ServerName is the MCP server name harnesses see; Claude exposes its tools
// as "mcp__navis__<tool>".
const ServerName = "navis"

// Server is the local MCP server guarded by a per-launch bearer token.
type Server struct {
	token   string
	handler http.Handler
}

// New creates the MCP server with all Navis tools registered.
func New(version string) (*Server, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return nil, err
	}
	srv := sdk.NewServer(&sdk.Implementation{Name: ServerName, Version: version}, nil)
	registerMockTools(srv)
	return &Server{
		token: hex.EncodeToString(buf),
		// Stateless JSON responses: each harness call is an independent request.
		handler: sdk.NewStreamableHTTPHandler(func(*http.Request) *sdk.Server { return srv },
			&sdk.StreamableHTTPOptions{Stateless: true, JSONResponse: true}),
	}, nil
}

// Token is the bearer token harness sessions must present.
func (s *Server) Token() string { return s.token }

// Handler serves Streamable HTTP, rejecting requests without the bearer token.
func (s *Server) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if subtle.ConstantTimeCompare([]byte(got), []byte(s.token)) != 1 {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		s.handler.ServeHTTP(w, r)
	})
}

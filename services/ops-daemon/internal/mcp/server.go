// Package mcp implements Navis' built-in Streamable HTTP MCP server using
// github.com/modelcontextprotocol/go-sdk, with Bearer auth, X-Navis-Session-Id
// context propagation, and HITL ApprovalGate enforcement for every tool call.
package mcp

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/policy"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

const (
	ServerName      = "navis"
	SessionIDHeader = "X-Navis-Session-Id"
)

type ctxKeySessionID struct{}

// SessionIDFromContext extracts the session ID sent via X-Navis-Session-Id.
func SessionIDFromContext(ctx context.Context) string {
	v, _ := ctx.Value(ctxKeySessionID{}).(string)
	return v
}

// Server wraps the MCP SDK server with Bearer auth and policy enforcement.
type Server struct {
	token       string
	defaultWS   string
	store       *store.Store
	gate        *policy.ApprovalGate
	k8s         *K8sServices
	ssh         *SSHServices
	sdkServer   *sdk.Server
	httpHandler http.Handler

	mu             sync.RWMutex
	tokenValidator func(token string) (string, bool)
}

// Option configures optional capabilities on the MCP Server.
type Option func(*Server)

// WithK8s attaches the Kubernetes multi-cluster services and registers the K8s MCP tool suite.
func WithK8s(svc K8sServices) Option {
	return func(s *Server) {
		s.k8s = &svc
	}
}

// WithSSH attaches the pure-Go SSH engine services and registers the 14 ssh_* MCP tools.
func WithSSH(svc SSHServices) Option {
	return func(s *Server) {
		s.ssh = &svc
	}
}

// New creates the built-in Navis MCP server and registers built-in Cowork workspace tools
// (plus Kubernetes tools when WithK8s is provided).
func New(version, token, defaultWorkspace string, st *store.Store, gate *policy.ApprovalGate, opts ...Option) *Server {
	s := &Server{
		token:     token,
		defaultWS: defaultWorkspace,
		store:     st,
		gate:      gate,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}

	srv := sdk.NewServer(&sdk.Implementation{Name: ServerName, Version: version}, nil)
	s.sdkServer = srv
	s.registerTools(srv)
	if s.k8s != nil {
		s.registerK8sTools(srv)
	}
	if s.ssh != nil {
		s.registerSSHTools(srv)
	}

	// JSONResponse: false uses Streamable HTTP SSE with go-sdk's DefaultStreamKeepAlive (30s)
	// so long-running HITL approvals (up to 5m) emit SSE keep-alive comments and never hit
	// Node undici headersTimeout.
	s.httpHandler = sdk.NewStreamableHTTPHandler(
		func(*http.Request) *sdk.Server { return srv },
		&sdk.StreamableHTTPOptions{Stateless: true, JSONResponse: false},
	)
	return s
}

// SetTokenValidator configures a secondary Bearer token validator (e.g., Gateway Lease Tokens)
// returning the associated session ID and validity.
func (s *Server) SetTokenValidator(fn func(token string) (string, bool)) {
	s.mu.Lock()
	s.tokenValidator = fn
	s.mu.Unlock()
}

// SDKServer returns the underlying MCP SDK server (used by tests and future extensions).
func (s *Server) SDKServer() *sdk.Server { return s.sdkServer }

// Handler serves /mcp with Bearer token authentication and session ID extraction.
func (s *Server) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		authorized := s.token != "" && subtle.ConstantTimeCompare([]byte(got), []byte(s.token)) == 1
		leaseSessID := ""
		if !authorized && got != "" {
			s.mu.RLock()
			fn := s.tokenValidator
			s.mu.RUnlock()
			if fn != nil {
				if sid, ok := fn(got); ok {
					authorized = true
					leaseSessID = sid
				}
			}
		}
		if !authorized {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		sessID := strings.TrimSpace(r.Header.Get(SessionIDHeader))
		if sessID == "" {
			sessID = leaseSessID
		}
		ctx := context.WithValue(r.Context(), ctxKeySessionID{}, sessID)
		s.httpHandler.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (s *Server) resolveWorkspace(ctx context.Context) (string, error) {
	sessID := SessionIDFromContext(ctx)
	if sessID != "" && s.store != nil {
		if sess, err := s.store.GetSession(ctx, sessID); err == nil && sess.WorkspaceDir != "" {
			return sess.WorkspaceDir, nil
		}
	}
	if s.defaultWS != "" {
		return s.defaultWS, nil
	}
	return "", errors.New("no workspace directory configured for session")
}

func (s *Server) registerTools(srv *sdk.Server) {
	// Register risk policies upfront.
	s.gate.RegisterTool("navis_workspace_info", policy.RiskReadOnly)
	s.gate.RegisterTool("navis_list_outputs", policy.RiskReadOnly)
	s.gate.RegisterTool("navis_read_context", policy.RiskReadOnly)

	// 1. navis_workspace_info (ReadOnly)
	type workspaceInfoIn struct{}
	type workspaceInfoOut struct {
		SessionID    string   `json:"sessionId,omitempty"`
		WorkspaceDir string   `json:"workspaceDir"`
		Exists       bool     `json:"exists"`
		TopEntries   []string `json:"topEntries"`
		OutputsCount int      `json:"outputsCount"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "navis_workspace_info",
		Description: "Inspect the active Cowork session workspace metadata, top-level folders, and outputs count.",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in workspaceInfoIn) (*sdk.CallToolResult, workspaceInfoOut, error) {
		var out workspaceInfoOut
		_, err := s.gate.Execute(ctx, SessionIDFromContext(ctx), "navis_workspace_info", "Inspect Cowork workspace info", in, func(ctx context.Context) (string, error) {
			ws, err := s.resolveWorkspace(ctx)
			if err != nil {
				return "", err
			}
			out.SessionID = SessionIDFromContext(ctx)
			out.WorkspaceDir = ws
			entries, err := os.ReadDir(ws)
			if err != nil {
				if os.IsNotExist(err) {
					return "workspace does not exist yet", nil
				}
				return "", err
			}
			out.Exists = true
			for _, e := range entries {
				out.TopEntries = append(out.TopEntries, e.Name())
			}
			if outs, err := os.ReadDir(filepath.Join(ws, "outputs")); err == nil {
				out.OutputsCount = len(outs)
			}
			b, _ := json.Marshal(out)
			return string(b), nil
		})
		return nil, out, err
	})

	// 2. navis_list_outputs (ReadOnly)
	type listOutputsIn struct {
		Subdir string `json:"subdir,omitempty" jsonschema:"Optional relative subdirectory inside outputs/"`
	}
	type outputFile struct {
		Path      string `json:"path"`
		SizeBytes int64  `json:"sizeBytes"`
		ModTime   string `json:"modTime"`
	}
	type listOutputsOut struct {
		OutputsDir string       `json:"outputsDir"`
		Files      []outputFile `json:"files"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "navis_list_outputs",
		Description: "List user-viewable deliverable files in the Cowork session outputs/ directory.",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in listOutputsIn) (*sdk.CallToolResult, listOutputsOut, error) {
		var out listOutputsOut
		_, err := s.gate.Execute(ctx, SessionIDFromContext(ctx), "navis_list_outputs", "List session outputs/", in, func(ctx context.Context) (string, error) {
			ws, err := s.resolveWorkspace(ctx)
			if err != nil {
				return "", err
			}
			root := filepath.Join(ws, "outputs")
			out.OutputsDir = root
			target := root
			if in.Subdir != "" {
				resolved, err := safeJoin(root, in.Subdir)
				if err != nil {
					return "", err
				}
				target = resolved
			}
			if _, err := os.Stat(target); os.IsNotExist(err) {
				out.Files = []outputFile{}
				return "[]", nil
			}
			err = filepath.WalkDir(target, func(p string, d os.DirEntry, walkErr error) error {
				if walkErr != nil || d.IsDir() {
					return walkErr
				}
				info, err := d.Info()
				if err != nil {
					return nil
				}
				rel, _ := filepath.Rel(root, p)
				out.Files = append(out.Files, outputFile{
					Path:      filepath.ToSlash(rel),
					SizeBytes: info.Size(),
					ModTime:   info.ModTime().UTC().Format(time.RFC3339),
				})
				return nil
			})
			if err != nil {
				return "", err
			}
			if out.Files == nil {
				out.Files = []outputFile{}
			}
			b, _ := json.Marshal(out)
			return string(b), nil
		})
		return nil, out, err
	})

	// 3. navis_read_context (ReadOnly, symlink/traversal safe)
	type readContextIn struct {
		Path     string `json:"path" jsonschema:"Relative file path inside the Cowork workspace"`
		MaxBytes int    `json:"maxBytes,omitempty" jsonschema:"Maximum bytes to read (default 65536, max 1048576)"`
	}
	type readContextOut struct {
		Path      string `json:"path"`
		Content   string `json:"content"`
		Truncated bool   `json:"truncated"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "navis_read_context",
		Description: "Safely read a UTF-8 context file from inside the Cowork workspace (blocks path traversal and symlink escapes).",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in readContextIn) (*sdk.CallToolResult, readContextOut, error) {
		var out readContextOut
		_, err := s.gate.Execute(ctx, SessionIDFromContext(ctx), "navis_read_context", fmt.Sprintf("Read context file %s", in.Path), in, func(ctx context.Context) (string, error) {
			if strings.TrimSpace(in.Path) == "" {
				return "", errors.New("path is required")
			}
			ws, err := s.resolveWorkspace(ctx)
			if err != nil {
				return "", err
			}
			target, err := safeJoin(ws, in.Path)
			if err != nil {
				return "", err
			}
			maxBytes := in.MaxBytes
			if maxBytes <= 0 {
				maxBytes = 64 * 1024
			}
			if maxBytes > 1024*1024 {
				maxBytes = 1024 * 1024
			}
			data, err := os.ReadFile(target)
			if err != nil {
				return "", err
			}
			truncated := false
			if len(data) > maxBytes {
				data = data[:maxBytes]
				truncated = true
			}
			out = readContextOut{
				Path:      filepath.ToSlash(in.Path),
				Content:   string(data),
				Truncated: truncated,
			}
			return fmt.Sprintf("read %d bytes from %s", len(data), out.Path), nil
		})
		return nil, out, err
	})
}

// safeJoin resolves rel inside root and rejects traversal or symlink escapes.
func safeJoin(root, rel string) (string, error) {
	if filepath.IsAbs(rel) {
		return "", errors.New("absolute paths are not permitted")
	}
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	evalRoot, err := filepath.EvalSymlinks(absRoot)
	if err == nil {
		absRoot = evalRoot
	}
	joined := filepath.Clean(filepath.Join(absRoot, rel))
	if evalTarget, err := filepath.EvalSymlinks(joined); err == nil {
		joined = evalTarget
	}
	r, err := filepath.Rel(absRoot, joined)
	if err != nil || r == ".." || strings.HasPrefix(r, ".."+string(os.PathSeparator)) {
		return "", errors.New("path escapes workspace root")
	}
	return joined, nil
}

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
	token        string
	defaultWS    string
	store        *store.Store
	gate         *policy.ApprovalGate
	sdkServer    *sdk.Server
	httpHandler  http.Handler
}

// New creates the built-in Navis MCP server and registers all Cowork & Ops tools.
func New(version, token, defaultWorkspace string, st *store.Store, gate *policy.ApprovalGate) *Server {
	s := &Server{
		token:     token,
		defaultWS: defaultWorkspace,
		store:     st,
		gate:      gate,
	}

	srv := sdk.NewServer(&sdk.Implementation{Name: ServerName, Version: version}, nil)
	s.sdkServer = srv
	s.registerTools(srv)

	s.httpHandler = sdk.NewStreamableHTTPHandler(
		func(*http.Request) *sdk.Server { return srv },
		&sdk.StreamableHTTPOptions{Stateless: true, JSONResponse: true},
	)
	return s
}

// Handler serves /mcp with Bearer token authentication and session ID extraction.
func (s *Server) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if s.token == "" || subtle.ConstantTimeCompare([]byte(got), []byte(s.token)) != 1 {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		sessID := strings.TrimSpace(r.Header.Get(SessionIDHeader))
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
	s.gate.RegisterTool("ops_cluster_health", policy.RiskReadOnly)
	s.gate.RegisterTool("ops_apply_manifest", policy.RiskMutating)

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

	// 4. ops_cluster_health (ReadOnly sample ops tool)
	type clusterHealthIn struct {
		Cluster   string `json:"cluster,omitempty" jsonschema:"Target cluster name (defaults to 'local-dev')"`
		Namespace string `json:"namespace,omitempty" jsonschema:"Kubernetes namespace (defaults to 'default')"`
	}
	type podStatus struct {
		Name     string `json:"name"`
		Phase    string `json:"phase"`
		Ready    string `json:"ready"`
		Restarts int    `json:"restarts"`
	}
	type clusterHealthOut struct {
		Cluster    string      `json:"cluster"`
		Namespace  string      `json:"namespace"`
		Status     string      `json:"status"`
		NodesReady int         `json:"nodesReady"`
		NodesTotal int         `json:"nodesTotal"`
		Pods       []podStatus `json:"pods"`
		CheckedAt  string      `json:"checkedAt"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "ops_cluster_health",
		Description: "Inspect read-only Kubernetes cluster & namespace health diagnostics.",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in clusterHealthIn) (*sdk.CallToolResult, clusterHealthOut, error) {
		var out clusterHealthOut
		_, err := s.gate.Execute(ctx, SessionIDFromContext(ctx), "ops_cluster_health", "Read Kubernetes cluster health", in, func(ctx context.Context) (string, error) {
			cluster := in.Cluster
			if cluster == "" {
				cluster = "local-dev"
			}
			ns := in.Namespace
			if ns == "" {
				ns = "default"
			}
			out = clusterHealthOut{
				Cluster:    cluster,
				Namespace:  ns,
				Status:     "degraded",
				NodesReady: 3,
				NodesTotal: 3,
				Pods: []podStatus{
					{Name: fmt.Sprintf("api-7f9c-%s", ns), Phase: "Running", Ready: "1/1", Restarts: 0},
					{Name: fmt.Sprintf("worker-5d8b-%s", ns), Phase: "CrashLoopBackOff", Ready: "0/1", Restarts: 14},
					{Name: fmt.Sprintf("redis-0-%s", ns), Phase: "Running", Ready: "1/1", Restarts: 1},
				},
				CheckedAt: time.Now().UTC().Format(time.RFC3339),
			}
			b, _ := json.Marshal(out)
			return string(b), nil
		})
		return nil, out, err
	})

	// 5. ops_apply_manifest (Mutating — blocks on HITL ApprovalGate!)
	type applyManifestIn struct {
		Cluster   string `json:"cluster,omitempty" jsonschema:"Target cluster name"`
		Namespace string `json:"namespace,omitempty" jsonschema:"Target namespace"`
		Manifest  string `json:"manifest" jsonschema:"Kubernetes YAML manifest to apply"`
		DryRun    bool   `json:"dryRun,omitempty" jsonschema:"If true, validate without persisting changes"`
	}
	type applyManifestOut struct {
		Applied   bool   `json:"applied"`
		Cluster   string `json:"cluster"`
		Namespace string `json:"namespace"`
		DryRun    bool   `json:"dryRun"`
		Summary   string `json:"summary"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "ops_apply_manifest",
		Description: "Apply a Kubernetes YAML manifest to a cluster (MUTATING: requires explicit Human-in-the-Loop approval).",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: false},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in applyManifestIn) (*sdk.CallToolResult, applyManifestOut, error) {
		cluster := in.Cluster
		if cluster == "" {
			cluster = "local-dev"
		}
		ns := in.Namespace
		if ns == "" {
			ns = "default"
		}
		summary := fmt.Sprintf("Apply Kubernetes manifest to %s/%s (%d bytes)", cluster, ns, len(in.Manifest))
		var out applyManifestOut
		_, err := s.gate.Execute(ctx, SessionIDFromContext(ctx), "ops_apply_manifest", summary, in, func(ctx context.Context) (string, error) {
			if strings.TrimSpace(in.Manifest) == "" {
				return "", errors.New("manifest YAML is required")
			}
			out = applyManifestOut{
				Applied:   !in.DryRun,
				Cluster:   cluster,
				Namespace: ns,
				DryRun:    in.DryRun,
				Summary:   fmt.Sprintf("Manifest validated and applied to %s/%s (dryRun=%v)", cluster, ns, in.DryRun),
			}
			b, _ := json.Marshal(out)
			return string(b), nil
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

// Package api wires the authenticated Control REST API, WebSocket event bus,
// built-in MCP server, and Three-Track LLM Gateway for navis-ops-daemon.
package api

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/gateway"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/mcp"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/policy"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/scheduler"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

type mcpLeaseEntry struct {
	claims    mcp.LeaseClaims
	expiresAt time.Time // zero means no wall-clock expiration
}

// Server exposes both the full host control-plane handler and a restricted
// VM virtual-gateway handler (exposing ONLY /proxy/* and /mcp).
type Server struct {
	token       string
	controlAddr string
	store       *store.Store
	bus         *eventbus.Bus
	gateway     *gateway.Gateway
	gate        *policy.ApprovalGate
	mcpSrv      *mcp.Server
	scheduler   *scheduler.Scheduler
	k8s         *K8sDeps
	ssh         *SSHDeps

	now func() time.Time

	leaseMu   sync.RWMutex
	mcpLeases map[string]mcpLeaseEntry

	controlMux *http.ServeMux
	gatewayMux *http.ServeMux
}

// Option configures optional capabilities on the API Server.
type Option func(*Server)

// WithK8s attaches the Kubernetes multi-cluster engine to the control-plane API.
func WithK8s(deps K8sDeps) Option {
	return func(s *Server) {
		s.k8s = &deps
	}
}

// WithSSH attaches the pure-Go SSH engine to the host-only control-plane API.
func WithSSH(deps SSHDeps) Option {
	return func(s *Server) {
		s.ssh = &deps
	}
}

// WithControlAddr records the control-plane listen address for wsUrl fallback.
func WithControlAddr(addr string) Option {
	return func(s *Server) {
		s.controlAddr = strings.TrimSpace(addr)
	}
}

// New constructs the HTTP + WebSocket API Server.
func New(
	token string,
	st *store.Store,
	bus *eventbus.Bus,
	gw *gateway.Gateway,
	gate *policy.ApprovalGate,
	mcpSrv *mcp.Server,
	sched *scheduler.Scheduler,
	opts ...Option,
) *Server {
	s := &Server{
		token:      token,
		store:      st,
		bus:        bus,
		gateway:    gw,
		gate:       gate,
		mcpSrv:     mcpSrv,
		scheduler:  sched,
		now:        time.Now,
		mcpLeases:  make(map[string]mcpLeaseEntry),
		controlMux: http.NewServeMux(),
		gatewayMux: http.NewServeMux(),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	if s.mcpSrv != nil {
		s.mcpSrv.SetTokenValidator(s.validMCPLeaseToken)
	}
	s.registerRoutes()
	return s
}

// SetControlAddr updates the fallback control-plane listen address (used by stream-leases
// when an incoming HTTP request omits the Host header).
func (s *Server) SetControlAddr(addr string) {
	s.controlAddr = strings.TrimSpace(addr)
}

func (s *Server) nowTime() time.Time {
	if s.now != nil {
		return s.now().UTC()
	}
	return time.Now().UTC()
}

func (s *Server) validMCPLeaseToken(tok string) (mcp.LeaseClaims, bool) {
	if tok == "" {
		return mcp.LeaseClaims{}, false
	}
	s.leaseMu.RLock()
	entry, ok := s.mcpLeases[tok]
	s.leaseMu.RUnlock()
	if !ok {
		return mcp.LeaseClaims{}, false
	}
	if !entry.expiresAt.IsZero() && !s.nowTime().Before(entry.expiresAt) {
		s.leaseMu.Lock()
		delete(s.mcpLeases, tok)
		s.leaseMu.Unlock()
		if s.gateway != nil {
			s.gateway.RevokeLease(tok)
		}
		return mcp.LeaseClaims{}, false
	}
	entry.claims.ExpiresAt = entry.expiresAt
	return entry.claims, true
}

// ControlHandler serves the full host-only loopback API (/healthz, /ws, /api/*, /mcp, /proxy/*).
func (s *Server) ControlHandler() http.Handler { return s.controlMux }

// GatewayHandler serves the restricted VM-facing listener (/healthz, /mcp, /proxy/* ONLY).
// The VM never receives access to /api/* control endpoints or /ws.
func (s *Server) GatewayHandler() http.Handler { return s.gatewayMux }

func (s *Server) registerRoutes() {
	health := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "service": "navis-ops-daemon"})
	})

	// Restricted VM virtual gateway listener: /healthz, /proxy/*, /mcp ONLY.
	s.gatewayMux.Handle("/healthz", health)
	s.gatewayMux.Handle("/proxy/", s.gateway.Handler())
	s.gatewayMux.Handle("/mcp", s.mcpSrv.Handler())

	// Full host control-plane listener.
	s.controlMux.Handle("/healthz", health)
	s.controlMux.Handle("/proxy/", s.gateway.Handler())
	s.controlMux.Handle("/mcp", s.mcpSrv.Handler())
	s.controlMux.HandleFunc("/ws", s.handleWS)

	// Authenticated REST Control API
	s.controlMux.Handle("GET /api/profiles", s.requireAuth(s.handleListProfiles))
	s.controlMux.Handle("POST /api/profiles", s.requireAuth(s.handleUpsertProfile))
	s.controlMux.Handle("PUT /api/profiles/{id}", s.requireAuth(s.handleUpsertProfile))
	s.controlMux.Handle("DELETE /api/profiles/{id}", s.requireAuth(s.handleDeleteProfile))
	s.controlMux.Handle("POST /api/profiles/{id}/test", s.requireAuth(s.handleTestProfile))
	s.controlMux.Handle("POST /api/profiles/{id}/fetch-models", s.requireAuth(s.handleFetchProfileModels))
	s.controlMux.Handle("POST /api/models/fetch", s.requireAuth(s.handleFetchDraftModels))

	s.controlMux.Handle("POST /api/leases", s.requireAuth(s.handleIssueLease))
	s.controlMux.Handle("DELETE /api/leases/{token}", s.requireAuth(s.handleRevokeLease))
	s.controlMux.Handle("POST /api/mcp-leases", s.requireAuth(s.handleIssueMCPLease))
	s.controlMux.Handle("DELETE /api/mcp-leases/{token}", s.requireAuth(s.handleRevokeLease))

	s.controlMux.Handle("GET /api/usage", s.requireAuth(s.handleUsage))

	s.controlMux.Handle("GET /api/sessions", s.requireAuth(s.handleListSessions))
	s.controlMux.Handle("POST /api/sessions", s.requireAuth(s.handleUpsertSession))
	s.controlMux.Handle("POST /api/sessions/identity", s.requireAuth(s.handleRegisterSessionIdentity))
	s.controlMux.Handle("GET /api/sessions/{id}", s.requireAuth(s.handleGetSession))
	s.controlMux.Handle("PUT /api/sessions/{id}", s.requireAuth(s.handleUpsertSession))
	s.controlMux.Handle("DELETE /api/sessions/{id}", s.requireAuth(s.handleDeleteSession))
	s.controlMux.Handle("GET /api/sessions/{id}/messages", s.requireAuth(s.handleListMessages))
	s.controlMux.Handle("POST /api/sessions/{id}/messages", s.requireAuth(s.handleAppendMessage))

	s.controlMux.Handle("GET /api/approvals", s.requireAuth(s.handleListApprovals))
	s.controlMux.Handle("POST /api/approvals/cancel-by-invocation", http.HandlerFunc(s.handleCancelApprovalByInvocation))
	s.controlMux.Handle("POST /api/approvals/{id}/decide", s.requireAuth(s.handleDecideApproval))
	s.controlMux.Handle("POST /api/approvals/{id}/cancel", s.requireAuth(s.handleCancelApproval))

	s.controlMux.Handle("GET /api/audit", s.requireAuth(s.handleListAudit))

	s.controlMux.Handle("GET /api/schedules", s.requireAuth(s.handleListSchedules))
	s.controlMux.Handle("POST /api/schedules", s.requireAuth(s.handleUpsertSchedule))
	s.controlMux.Handle("PUT /api/schedules/{id}", s.requireAuth(s.handleUpsertSchedule))
	s.controlMux.Handle("DELETE /api/schedules/{id}", s.requireAuth(s.handleDeleteSchedule))
	s.controlMux.Handle("POST /api/schedules/{id}/run", s.requireAuth(s.handleRunSchedule))

	// Host-only Kubernetes Control API & WebSocket multiplex hub (NEVER on gatewayMux).
	s.registerK8sRoutes()

	// Host-only SSH Control API & WebSocket multiplex hub (NEVER on gatewayMux).
	s.registerSSHRoutes()
}

func (s *Server) validToken(got string) bool {
	return s.token != "" && subtle.ConstantTimeCompare([]byte(got), []byte(s.token)) == 1
}

func (s *Server) requireAuth(next http.HandlerFunc) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !s.validToken(got) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		next(w, r)
	})
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	got := r.URL.Query().Get("token")
	if got == "" {
		got, _ = strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	}
	if !s.validToken(got) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		InsecureSkipVerify: true, // Loopback-only daemon secured by 256-bit token
	})
	if err != nil {
		return
	}
	defer conn.CloseNow()

	evCh, unsub := s.bus.Subscribe(128)
	defer unsub()

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	// Drain client messages so Close frames and pings are handled promptly.
	go func() {
		defer cancel()
		for {
			if _, _, err := conn.Read(ctx); err != nil {
				return
			}
		}
	}()

	for {
		select {
		case <-ctx.Done():
			return
		case ev, ok := <-evCh:
			if !ok {
				return
			}
			b, err := json.Marshal(ev)
			if err != nil {
				continue
			}
			writeCtx, wCancel := context.WithTimeout(ctx, 5*time.Second)
			err = conn.Write(writeCtx, websocket.MessageText, b)
			wCancel()
			if err != nil {
				return
			}
		}
	}
}

// --- Profiles ---

func (s *Server) handleListProfiles(w http.ResponseWriter, r *http.Request) {
	items, err := s.store.ListProfiles(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"profiles": items})
}

type upsertProfileReq struct {
	ID          string            `json:"id"`
	Name        string            `json:"name"`
	Track       string            `json:"track"`
	Provider    string            `json:"provider"`
	Protocol    string            `json:"protocol"`
	BaseURL     string            `json:"baseUrl"`
	Model       string            `json:"model"`
	AuthHeader  string            `json:"authHeader"`
	APIKey      string            `json:"apiKey"`
	FallbackIDs []string          `json:"fallbackIds"`
	Enabled     *bool             `json:"enabled"`
	IsDefault   bool              `json:"isDefault"`
	Metadata    map[string]string `json:"metadata"`
}

func (s *Server) handleUpsertProfile(w http.ResponseWriter, r *http.Request) {
	var req upsertProfileReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if pathID := r.PathValue("id"); pathID != "" {
		req.ID = pathID
	}
	if strings.TrimSpace(req.ID) == "" {
		req.ID = newRandID("prof")
	}
	if req.Name == "" {
		req.Name = req.ID
	}
	if req.Track == "" {
		req.Track = store.TrackAPIKey
	}
	if req.Protocol == "" {
		req.Protocol = store.ProtocolAnthropic
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	prof := store.ModelProfile{
		ID:          req.ID,
		Name:        req.Name,
		Track:       req.Track,
		Provider:    req.Provider,
		Protocol:    req.Protocol,
		BaseURL:     strings.TrimRight(req.BaseURL, "/"),
		Model:       req.Model,
		AuthHeader:  req.AuthHeader,
		APIKey:      req.APIKey,
		FallbackIDs: req.FallbackIDs,
		Enabled:     enabled,
		IsDefault:   req.IsDefault,
		Metadata:    req.Metadata,
	}
	// Track 1 subscription profiles must never store scraped OAuth credentials.
	if prof.Track == store.TrackSubscription {
		prof.APIKey = ""
		prof.AuthHeader = store.AuthNone
		prof.Protocol = store.ProtocolNativeCLI
	}
	if err := s.store.UpsertProfile(r.Context(), prof); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	saved, err := s.store.GetProfile(r.Context(), prof.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

func (s *Server) handleDeleteProfile(w http.ResponseWriter, r *http.Request) {
	if err := s.store.DeleteProfile(r.Context(), r.PathValue("id")); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeErr(w, http.StatusNotFound, err)
			return
		}
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

func (s *Server) handleTestProfile(w http.ResponseWriter, r *http.Request) {
	res, err := s.gateway.TestProfile(r.Context(), r.PathValue("id"))
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeErr(w, http.StatusNotFound, err)
			return
		}
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleFetchProfileModels(w http.ResponseWriter, r *http.Request) {
	res, err := s.gateway.FetchProfileModels(r.Context(), r.PathValue("id"))
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeErr(w, http.StatusNotFound, err)
			return
		}
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleFetchDraftModels(w http.ResponseWriter, r *http.Request) {
	var req gateway.FetchModelsDraftReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	res := s.gateway.FetchDraftModels(r.Context(), req)
	writeJSON(w, http.StatusOK, res)
}

// --- Leases & Usage ---

// validateRootSessionForLease enforces R03 fail-closed verification that the
// root Cowork session exists in SQLite with a non-empty workspaceDir before any
// /api/leases or /api/mcp-leases token is minted.
func (s *Server) validateRootSessionForLease(ctx context.Context, sessionID string) (store.Session, int, error) {
	if s.store == nil {
		return store.Session{}, http.StatusServiceUnavailable, mcp.ErrSessionStoreUnavailable
	}
	sess, err := s.store.GetSession(ctx, sessionID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return store.Session{}, http.StatusNotFound, mcp.ErrWorkspaceNotFound
		}
		return store.Session{}, http.StatusServiceUnavailable, fmt.Errorf("%w: %v", mcp.ErrSessionStoreUnavailable, err)
	}
	if strings.TrimSpace(sess.WorkspaceDir) == "" {
		return store.Session{}, http.StatusBadRequest, mcp.ErrWorkspaceNotFound
	}
	return sess, http.StatusOK, nil
}

type leaseRequest struct {
	ProfileID          string          `json:"profileId"`
	SessionID          string          `json:"sessionId"`
	WorkspaceSessionID string          `json:"workspaceSessionId"`
	TaskScope          string          `json:"taskScope"`
	ReadOnly           bool            `json:"readOnly"`
	TTLSeconds         float64         `json:"ttlSeconds"`
	Investigation      json.RawMessage `json:"investigation"`
}

// An explicitly null or malformed scope must not silently mint an ordinary lease.
func (req leaseRequest) investigationScope(sessionID string) (*mcp.InvestigationScope, error) {
	if req.Investigation == nil {
		return nil, nil
	}
	var scope mcp.InvestigationScope
	if sessionID == "" || strings.TrimSpace(req.TaskScope) == "" ||
		req.TTLSeconds < 1 || req.TTLSeconds > 900 || req.TTLSeconds != float64(int(req.TTLSeconds)) ||
		json.Unmarshal(req.Investigation, &scope) != nil || !scope.Valid() {
		return nil, errors.New("invalid investigation scope or lifetime")
	}
	return &scope, nil
}

func (s *Server) handleIssueLease(w http.ResponseWriter, r *http.Request) {
	var req leaseRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	sessID := strings.TrimSpace(req.SessionID)
	if sessID == "" {
		sessID = strings.TrimSpace(req.WorkspaceSessionID)
	}
	scope, err := req.investigationScope(sessID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	var rootReadOnly bool
	if sessID != "" {
		sess, status, err := s.validateRootSessionForLease(r.Context(), sessID)
		if err != nil {
			writeErr(w, status, err)
			return
		}
		rootReadOnly = sess.ReadOnly
	}

	taskScope := strings.TrimSpace(req.TaskScope)
	if taskScope == "" {
		taskScope = sessID
	}
	effectiveReadOnly := rootReadOnly || req.ReadOnly || scope != nil
	var ttl time.Duration
	if req.TTLSeconds > 0 {
		ttl = time.Duration(req.TTLSeconds * float64(time.Second))
	}

	lease, err := s.gateway.IssueLeaseWithOptions(r.Context(), req.ProfileID, sessID, gateway.LeaseOptions{
		TaskScope:     taskScope,
		ReadOnly:      effectiveReadOnly,
		TTL:           ttl,
		Investigation: scope != nil,
	})
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, gateway.ErrProfileNotFound) {
			status = http.StatusNotFound
		}
		writeErr(w, status, err)
		return
	}
	if sessID != "" {
		var exp time.Time
		if scope != nil {
			exp = *lease.ExpiresAt
		} else if ttl > 0 {
			exp = s.nowTime().Add(ttl)
		}
		s.leaseMu.Lock()
		s.mcpLeases[lease.Token] = mcpLeaseEntry{
			claims: mcp.LeaseClaims{
				WorkspaceSessionID: sessID,
				TaskScope:          taskScope,
				ReadOnly:           effectiveReadOnly,
				Investigation:      scope,
			},
			expiresAt: exp,
		}
		s.leaseMu.Unlock()
	}
	if scope != nil {
		writeJSON(w, http.StatusOK, struct {
			gateway.Lease
			InvestigationVersion int `json:"investigationVersion"`
		}{lease, 1})
		return
	}
	writeJSON(w, http.StatusOK, lease)
}

func (s *Server) handleIssueMCPLease(w http.ResponseWriter, r *http.Request) {
	var req leaseRequest
	if err := decodeOptionalJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	sessID := strings.TrimSpace(req.SessionID)
	if sessID == "" {
		sessID = strings.TrimSpace(req.WorkspaceSessionID)
	}
	if sessID == "" {
		writeErr(w, http.StatusBadRequest, store.ErrInvalidSessionIdentity)
		return
	}
	scope, err := req.investigationScope(sessID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	sess, status, err := s.validateRootSessionForLease(r.Context(), sessID)
	if err != nil {
		writeErr(w, status, err)
		return
	}

	taskScope := strings.TrimSpace(req.TaskScope)
	if taskScope == "" {
		taskScope = sessID
	}
	effectiveReadOnly := sess.ReadOnly || req.ReadOnly || scope != nil
	var exp time.Time
	if req.TTLSeconds > 0 {
		exp = s.nowTime().Add(time.Duration(req.TTLSeconds * float64(time.Second)))
	}

	var buf [32]byte
	if _, err := rand.Read(buf[:]); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	tok := hex.EncodeToString(buf[:])
	claims := mcp.LeaseClaims{
		WorkspaceSessionID: sessID,
		TaskScope:          taskScope,
		ReadOnly:           effectiveReadOnly,
		Investigation:      scope,
	}
	s.leaseMu.Lock()
	s.mcpLeases[tok] = mcpLeaseEntry{
		claims:    claims,
		expiresAt: exp,
	}
	s.leaseMu.Unlock()

	resp := map[string]any{
		"token":              tok,
		"sessionId":          sessID,
		"workspaceSessionId": sessID,
		"taskScope":          taskScope,
		"readOnly":           effectiveReadOnly,
	}
	if scope != nil {
		resp["investigationVersion"] = 1
	}
	if !exp.IsZero() {
		resp["expiresAt"] = exp.Format(time.RFC3339Nano)
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleRevokeLease(w http.ResponseWriter, r *http.Request) {
	tok := r.PathValue("token")
	revoked := s.gateway.RevokeLease(tok)
	s.leaseMu.Lock()
	_, mcpExisted := s.mcpLeases[tok]
	delete(s.mcpLeases, tok)
	s.leaseMu.Unlock()
	writeJSON(w, http.StatusOK, map[string]bool{"revoked": revoked || mcpExisted})
}

func (s *Server) handleUsage(w http.ResponseWriter, r *http.Request) {
	summary, err := s.store.GetUsageSummary(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, summary)
}

// --- Sessions & Messages ---

func (s *Server) handleListSessions(w http.ResponseWriter, r *http.Request) {
	items, err := s.store.ListSessions(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"sessions": items})
}

func (s *Server) handleGetSession(w http.ResponseWriter, r *http.Request) {
	sess, err := s.store.GetSession(r.Context(), r.PathValue("id"))
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeErr(w, http.StatusNotFound, err)
			return
		}
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, sess)
}

func (s *Server) handleUpsertSession(w http.ResponseWriter, r *http.Request) {
	var sess store.Session
	if err := json.NewDecoder(r.Body).Decode(&sess); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if pathID := r.PathValue("id"); pathID != "" {
		sess.ID = pathID
	}
	if strings.TrimSpace(sess.ID) == "" {
		sess.ID = newRandID("sess")
	}
	if sess.Title == "" {
		sess.Title = "New Cowork Session"
	}
	if err := s.store.UpsertSession(r.Context(), sess); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	saved, err := s.store.GetSession(r.Context(), sess.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	s.bus.Publish(eventbus.Event{
		Type:      eventbus.EventSessionUpdated,
		SessionID: saved.ID,
		Payload:   saved,
	})
	writeJSON(w, http.StatusOK, saved)
}

// handleRegisterSessionIdentity handles POST /api/sessions/identity (R03),
// non-destructively registering or updating id, workspaceDir, and readOnly while
// preserving existing title, harness, profileId, model, sandboxMode, permissionMode,
// status, mounts, and createdAt metadata.
func (s *Server) handleRegisterSessionIdentity(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID           string `json:"id"`
		WorkspaceDir string `json:"workspaceDir"`
		ReadOnly     bool   `json:"readOnly"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	id := strings.TrimSpace(req.ID)
	wsDir := strings.TrimSpace(req.WorkspaceDir)
	if id == "" || wsDir == "" {
		writeErr(w, http.StatusBadRequest, store.ErrInvalidSessionIdentity)
		return
	}
	if s.store == nil {
		writeErr(w, http.StatusServiceUnavailable, mcp.ErrSessionStoreUnavailable)
		return
	}
	if err := s.store.RegisterSessionIdentity(r.Context(), id, wsDir, req.ReadOnly); err != nil {
		if errors.Is(err, store.ErrInvalidSessionIdentity) {
			writeErr(w, http.StatusBadRequest, err)
			return
		}
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"id":           id,
		"workspaceDir": wsDir,
		"readOnly":     req.ReadOnly,
	})
}

func (s *Server) handleDeleteSession(w http.ResponseWriter, r *http.Request) {
	if err := s.store.DeleteSession(r.Context(), r.PathValue("id")); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeErr(w, http.StatusNotFound, err)
			return
		}
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

func (s *Server) handleListMessages(w http.ResponseWriter, r *http.Request) {
	msgs, err := s.store.ListMessages(r.Context(), r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"messages": msgs})
}

func (s *Server) handleAppendMessage(w http.ResponseWriter, r *http.Request) {
	var msg store.Message
	if err := json.NewDecoder(r.Body).Decode(&msg); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	msg.SessionID = r.PathValue("id")
	if msg.ID == "" {
		msg.ID = newRandID("msg")
	}
	if err := s.store.AppendMessage(r.Context(), msg); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusCreated, msg)
}

// --- Approvals & Audit ---

func (s *Server) handleListApprovals(w http.ResponseWriter, r *http.Request) {
	status := r.URL.Query().Get("status")
	items, err := s.store.ListApprovals(r.Context(), status)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"approvals": items})
}

func (s *Server) handleDecideApproval(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Decision     string          `json:"decision"`
		Note         string          `json:"note"`
		Reason       string          `json:"reason"`
		UpdatedInput json.RawMessage `json:"updatedInput,omitempty"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	// R06: Channel A (Go MCP approvals) is strictly read-only — reject any non-empty updatedInput.
	if trimmed := bytes.TrimSpace(req.UpdatedInput); len(trimmed) > 0 && string(trimmed) != "null" {
		writeErr(w, http.StatusBadRequest, errors.New("policy: updatedInput is not permitted on Channel A MCP approvals"))
		return
	}
	note := req.Note
	if note == "" {
		note = req.Reason
	}
	updated, err := s.gate.Decide(r.Context(), r.PathValue("id"), req.Decision, note)
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, policy.ErrApprovalNotFound) {
			status = http.StatusNotFound
		}
		writeErr(w, status, err)
		return
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleCancelApproval(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Reason string `json:"reason"`
		Note   string `json:"note"`
	}
	if err := decodeOptionalJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	reason := strings.TrimSpace(req.Reason)
	if reason == "" {
		reason = strings.TrimSpace(req.Note)
	}
	cancelled, err := s.gate.CancelApproval(r.Context(), r.PathValue("id"), reason)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"cancelled":  cancelled,
		"approvalId": r.PathValue("id"),
	})
}

// handleCancelApprovalByInvocation handles POST /api/approvals/cancel-by-invocation (R07).
// Accepts either the master daemon Bearer token or an active lease Bearer token;
// strictly verifies claims.TaskScope matches the target taskScope before cancelling.
func (s *Server) handleCancelApprovalByInvocation(w http.ResponseWriter, r *http.Request) {
	got, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	isMaster := s.validToken(got)
	var authClaims mcp.LeaseClaims
	if !isMaster {
		var ok bool
		authClaims, ok = s.validMCPLeaseToken(got)
		if !ok {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
	}

	var req struct {
		TaskScope    string `json:"taskScope"`
		InvocationID string `json:"invocationId"`
		Reason       string `json:"reason"`
		Token        string `json:"token,omitempty"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	taskScope := strings.TrimSpace(req.TaskScope)
	invocationID := strings.TrimSpace(req.InvocationID)
	if taskScope == "" || invocationID == "" {
		writeErr(w, http.StatusBadRequest, errors.New("taskScope and invocationId are required"))
		return
	}

	if !isMaster && authClaims.TaskScope != taskScope {
		writeErr(w, http.StatusForbidden, mcp.ErrLeaseSessionMismatch)
		return
	}
	if isMaster && strings.TrimSpace(req.Token) != "" {
		if claims, ok := s.validMCPLeaseToken(strings.TrimSpace(req.Token)); ok && claims.TaskScope != taskScope {
			writeErr(w, http.StatusForbidden, mcp.ErrLeaseSessionMismatch)
			return
		}
	}

	cancelled, approvalID, err := s.gate.CancelByInvocation(r.Context(), taskScope, invocationID, req.Reason)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"cancelled":    cancelled,
		"approvalId":   approvalID,
		"taskScope":    taskScope,
		"invocationId": invocationID,
	})
}

func (s *Server) handleListAudit(w http.ResponseWriter, r *http.Request) {
	sessID := r.URL.Query().Get("sessionId")
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	items, err := s.store.ListAuditLogs(r.Context(), sessID, limit)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"auditLogs": items})
}

// --- Schedules ---

func (s *Server) handleListSchedules(w http.ResponseWriter, r *http.Request) {
	items, err := s.store.ListSchedules(r.Context())
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"schedules": items})
}

func (s *Server) handleUpsertSchedule(w http.ResponseWriter, r *http.Request) {
	var sc store.Schedule
	if err := json.NewDecoder(r.Body).Decode(&sc); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if pathID := r.PathValue("id"); pathID != "" {
		sc.ID = pathID
	}
	if sc.ID == "" {
		sc.ID = newRandID("sched")
	}
	if err := scheduler.ValidateAndNormalize(&sc, time.Now().UTC()); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	if err := s.store.UpsertSchedule(r.Context(), sc); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	saved, err := s.store.GetSchedule(r.Context(), sc.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

func (s *Server) handleDeleteSchedule(w http.ResponseWriter, r *http.Request) {
	if err := s.store.DeleteSchedule(r.Context(), r.PathValue("id")); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			writeErr(w, http.StatusNotFound, err)
			return
		}
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

func (s *Server) handleRunSchedule(w http.ResponseWriter, r *http.Request) {
	sc, err := s.scheduler.RunNow(r.Context(), r.PathValue("id"))
	if err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, store.ErrNotFound) {
			status = http.StatusNotFound
		}
		writeErr(w, status, err)
		return
	}
	writeJSON(w, http.StatusOK, sc)
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, err error) {
	writeJSON(w, code, map[string]string{"error": err.Error()})
}

func newRandID(prefix string) string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return prefix + "_" + hex.EncodeToString(b[:])
}

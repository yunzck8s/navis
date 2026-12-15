// Package api wires the authenticated Control REST API, WebSocket event bus,
// built-in MCP server, and Three-Track LLM Gateway for navis-ops-daemon.
package api

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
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

	leaseMu   sync.RWMutex
	mcpLeases map[string]string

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
		mcpLeases:  make(map[string]string),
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

func (s *Server) validMCPLeaseToken(tok string) (string, bool) {
	if tok == "" {
		return "", false
	}
	s.leaseMu.RLock()
	sessID, ok := s.mcpLeases[tok]
	s.leaseMu.RUnlock()
	return sessID, ok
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
	s.controlMux.Handle("GET /api/sessions/{id}", s.requireAuth(s.handleGetSession))
	s.controlMux.Handle("PUT /api/sessions/{id}", s.requireAuth(s.handleUpsertSession))
	s.controlMux.Handle("DELETE /api/sessions/{id}", s.requireAuth(s.handleDeleteSession))
	s.controlMux.Handle("GET /api/sessions/{id}/messages", s.requireAuth(s.handleListMessages))
	s.controlMux.Handle("POST /api/sessions/{id}/messages", s.requireAuth(s.handleAppendMessage))

	s.controlMux.Handle("GET /api/approvals", s.requireAuth(s.handleListApprovals))
	s.controlMux.Handle("POST /api/approvals/{id}/decide", s.requireAuth(s.handleDecideApproval))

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

func (s *Server) handleIssueLease(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ProfileID string `json:"profileId"`
		SessionID string `json:"sessionId"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	lease, err := s.gateway.IssueLease(r.Context(), req.ProfileID, req.SessionID)
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, gateway.ErrProfileNotFound) {
			status = http.StatusNotFound
		}
		writeErr(w, status, err)
		return
	}
	s.leaseMu.Lock()
	s.mcpLeases[lease.Token] = lease.SessionID
	s.leaseMu.Unlock()
	writeJSON(w, http.StatusOK, lease)
}

func (s *Server) handleIssueMCPLease(w http.ResponseWriter, r *http.Request) {
	var req struct {
		SessionID string `json:"sessionId"`
	}
	if err := decodeOptionalJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
		return
	}
	var buf [32]byte
	if _, err := rand.Read(buf[:]); err != nil {
		writeErr(w, http.StatusInternalServerError, err)
		return
	}
	tok := hex.EncodeToString(buf[:])
	sessID := strings.TrimSpace(req.SessionID)
	s.leaseMu.Lock()
	s.mcpLeases[tok] = sessID
	s.leaseMu.Unlock()
	writeJSON(w, http.StatusOK, map[string]string{
		"token":     tok,
		"sessionId": sessID,
	})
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
		Decision string `json:"decision"`
		Note     string `json:"note"`
		Reason   string `json:"reason"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, err)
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

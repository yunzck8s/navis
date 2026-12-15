package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	sshtypes "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

// --- M3 Tunnels ---

func (s *Server) handleSSHListTunnels(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.Tunnels != nil) {
		return
	}
	hostID := strings.TrimSpace(r.URL.Query().Get("hostId"))
	views, err := s.ssh.Tunnels.ListTunnels(r.Context(), hostID)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"tunnels": views})
}

func (s *Server) handleSSHSaveTunnel(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil && s.ssh != nil && s.ssh.Tunnels != nil) {
		return
	}
	var req struct {
		ID            string `json:"id"`
		HostID        string `json:"hostId"`
		Name          string `json:"name"`
		Direction     string `json:"direction"`
		LocalAddr     string `json:"localAddr"`
		LocalPort     int    `json:"localPort"`
		RemoteAddr    string `json:"remoteAddr"`
		RemotePort    int    `json:"remotePort"`
		AutoStart     bool   `json:"autoStart"`
		AutoReconnect *bool  `json:"autoReconnect"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid tunnel payload", err))
		return
	}
	if pathID := strings.TrimSpace(r.PathValue("id")); pathID != "" {
		req.ID = pathID
	}
	if strings.TrimSpace(req.ID) == "" {
		req.ID = newRandID("sshtun")
	}
	req.HostID = strings.TrimSpace(req.HostID)
	req.Name = strings.TrimSpace(req.Name)
	req.Direction = strings.ToLower(strings.TrimSpace(req.Direction))
	if req.HostID == "" || req.Name == "" {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "hostId and name are required"))
		return
	}
	if req.Direction == "" {
		req.Direction = "local"
	}
	switch req.Direction {
	case "local", "remote", "dynamic":
	default:
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "direction must be local, remote, or dynamic"))
		return
	}
	if req.LocalPort < 0 || req.LocalPort > 65535 || req.RemotePort < 0 || req.RemotePort > 65535 {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "ports must be between 0 and 65535"))
		return
	}
	autoRecon := true
	if req.AutoReconnect != nil {
		autoRecon = *req.AutoReconnect
	}
	localAddr := strings.TrimSpace(req.LocalAddr)
	if localAddr == "" {
		localAddr = "127.0.0.1"
	}

	rec := store.SSHTunnel{
		ID:            req.ID,
		HostID:        req.HostID,
		Name:          req.Name,
		Direction:     req.Direction,
		LocalAddr:     localAddr,
		LocalPort:     req.LocalPort,
		RemoteAddr:    strings.TrimSpace(req.RemoteAddr),
		RemotePort:    req.RemotePort,
		AutoStart:     req.AutoStart,
		AutoReconnect: autoRecon,
	}
	start := time.Now()
	err := s.store.UpsertSSHTunnel(r.Context(), rec)
	s.recordSSHUIAudit(req.HostID, "save_tunnel", "mutating", fmt.Sprintf("id=%s dir=%s", rec.ID, rec.Direction), time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	views, err := s.ssh.Tunnels.ListTunnels(r.Context(), req.HostID)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	for _, v := range views {
		if v.ID == rec.ID {
			writeJSON(w, http.StatusOK, v)
			return
		}
	}
	writeJSON(w, http.StatusOK, rec)
}

func (s *Server) handleSSHDeleteTunnel(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil && s.ssh != nil && s.ssh.Tunnels != nil) {
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	_, _ = s.ssh.Tunnels.StopTunnel(r.Context(), id)
	start := time.Now()
	err := s.store.DeleteSSHTunnel(r.Context(), id)
	s.recordSSHUIAudit("", "delete_tunnel", "destructive", "tunnelId="+id, time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true, "deleted": true})
}

func (s *Server) handleSSHStartTunnel(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.Tunnels != nil) {
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	start := time.Now()
	view, err := s.ssh.Tunnels.StartTunnel(r.Context(), id)
	s.recordSSHUIAudit(view.HostID, "start_tunnel", "mutating", "tunnelId="+id, time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

func (s *Server) handleSSHStopTunnel(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.Tunnels != nil) {
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	start := time.Now()
	view, err := s.ssh.Tunnels.StopTunnel(r.Context(), id)
	s.recordSSHUIAudit(view.HostID, "stop_tunnel", "mutating", "tunnelId="+id, time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

// --- M3 Quick Commands ---

type quickCommandDTO struct {
	ID           string              `json:"id"`
	GroupID      *string             `json:"groupId,omitempty"`
	Name         string              `json:"name"`
	Content      string              `json:"content"`
	ExecMode     string              `json:"execMode"`
	Note         string              `json:"note"`
	ParamHistory map[string][]string `json:"paramHistory"`
	SortOrder    int                 `json:"sortOrder"`
	CreatedAt    string              `json:"createdAt,omitempty"`
	UpdatedAt    string              `json:"updatedAt,omitempty"`
}

func toQuickCommandDTO(c store.SSHQuickCommand) quickCommandDTO {
	hist := make(map[string][]string)
	if len(c.ParamHistoryJSON) > 0 {
		_ = json.Unmarshal(c.ParamHistoryJSON, &hist)
	}
	var gid *string
	if c.GroupID != "" {
		g := c.GroupID
		gid = &g
	}
	return quickCommandDTO{
		ID:           c.ID,
		GroupID:      gid,
		Name:         c.Name,
		Content:      c.Content,
		ExecMode:     c.ExecMode,
		Note:         c.Note,
		ParamHistory: hist,
		SortOrder:    c.SortOrder,
		CreatedAt:    c.CreatedAt.UTC().Format(time.RFC3339),
		UpdatedAt:    c.UpdatedAt.UTC().Format(time.RFC3339),
	}
}

func (s *Server) handleSSHListQuickCommands(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	recs, err := s.store.ListSSHQuickCommands(r.Context())
	if err != nil {
		writeSshErr(w, err)
		return
	}
	out := make([]quickCommandDTO, 0, len(recs))
	for _, c := range recs {
		out = append(out, toQuickCommandDTO(c))
	}
	writeJSON(w, http.StatusOK, map[string]any{"commands": out})
}

func (s *Server) handleSSHSaveQuickCommand(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	var req struct {
		ID           string              `json:"id"`
		GroupID      *string             `json:"groupId"`
		Name         string              `json:"name"`
		Content      string              `json:"content"`
		ExecMode     string              `json:"execMode"`
		Note         string              `json:"note"`
		ParamHistory map[string][]string `json:"paramHistory"`
		SortOrder    int                 `json:"sortOrder"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid quick command payload", err))
		return
	}
	if pathID := strings.TrimSpace(r.PathValue("id")); pathID != "" {
		req.ID = pathID
	}
	if strings.TrimSpace(req.ID) == "" {
		req.ID = newRandID("sshcmd")
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" || strings.TrimSpace(req.Content) == "" {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "name and content are required"))
		return
	}
	mode := strings.ToLower(strings.TrimSpace(req.ExecMode))
	if mode == "" {
		mode = "fill"
	}
	switch mode {
	case "fill", "paste", "exec":
	default:
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "execMode must be fill, paste, or exec"))
		return
	}
	gid := ""
	if req.GroupID != nil {
		gid = strings.TrimSpace(*req.GroupID)
	}
	histJSON := json.RawMessage("{}")
	if len(req.ParamHistory) > 0 {
		if b, err := json.Marshal(req.ParamHistory); err == nil {
			histJSON = b
		}
	}
	now := time.Now().UTC()
	rec := store.SSHQuickCommand{
		ID:               req.ID,
		GroupID:          gid,
		Name:             req.Name,
		Content:          req.Content,
		ExecMode:         mode,
		Note:             req.Note,
		ParamHistoryJSON: histJSON,
		SortOrder:        req.SortOrder,
		CreatedAt:        now,
		UpdatedAt:        now,
	}
	if err := s.store.UpsertSSHQuickCommand(r.Context(), rec); err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, toQuickCommandDTO(rec))
}

func (s *Server) handleSSHDeleteQuickCommand(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if err := s.store.DeleteSSHQuickCommand(r.Context(), id); err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true, "deleted": true})
}

// --- M3 Bookmarks ---

type bookmarkDTO struct {
	ID         string  `json:"id"`
	HostID     *string `json:"hostId,omitempty"`
	Label      string  `json:"label"`
	RemotePath string  `json:"remotePath"`
	CreatedAt  string  `json:"createdAt,omitempty"`
}

func toBookmarkDTO(b store.SSHBookmark) bookmarkDTO {
	var hid *string
	if b.HostID != "" {
		h := b.HostID
		hid = &h
	}
	return bookmarkDTO{
		ID:         b.ID,
		HostID:     hid,
		Label:      b.Label,
		RemotePath: b.RemotePath,
		CreatedAt:  b.CreatedAt.UTC().Format(time.RFC3339),
	}
}

func (s *Server) handleSSHListBookmarks(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	hostID := strings.TrimSpace(r.URL.Query().Get("hostId"))
	recs, err := s.store.ListSSHBookmarks(r.Context(), hostID)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	out := make([]bookmarkDTO, 0, len(recs))
	for _, b := range recs {
		out = append(out, toBookmarkDTO(b))
	}
	writeJSON(w, http.StatusOK, map[string]any{"bookmarks": out})
}

func (s *Server) handleSSHSaveBookmark(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	var req struct {
		ID         string  `json:"id"`
		HostID     *string `json:"hostId"`
		Label      string  `json:"label"`
		RemotePath string  `json:"remotePath"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid bookmark payload", err))
		return
	}
	if pathID := strings.TrimSpace(r.PathValue("id")); pathID != "" {
		req.ID = pathID
	}
	if strings.TrimSpace(req.ID) == "" {
		req.ID = newRandID("sshbmk")
	}
	req.Label = strings.TrimSpace(req.Label)
	req.RemotePath = strings.TrimSpace(req.RemotePath)
	if req.Label == "" || req.RemotePath == "" {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "label and remotePath are required"))
		return
	}
	hid := ""
	if req.HostID != nil {
		hid = strings.TrimSpace(*req.HostID)
	}
	rec := store.SSHBookmark{
		ID:         req.ID,
		HostID:     hid,
		Label:      req.Label,
		RemotePath: req.RemotePath,
		CreatedAt:  time.Now().UTC(),
	}
	if err := s.store.UpsertSSHBookmark(r.Context(), rec); err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, toBookmarkDTO(rec))
}

func (s *Server) handleSSHDeleteBookmark(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if err := s.store.DeleteSSHBookmark(r.Context(), id); err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true, "deleted": true})
}

// --- M3 Command History ---

func (s *Server) handleSSHListCommandHistory(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	q := r.URL.Query()
	hostID := strings.TrimSpace(q.Get("hostId"))
	query := strings.TrimSpace(q.Get("query"))
	limit := 200
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			limit = n
		}
	}
	items, err := s.store.SearchSSHCommandHistory(r.Context(), hostID, query, limit)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

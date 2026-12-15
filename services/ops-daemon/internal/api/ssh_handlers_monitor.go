package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	sshtypes "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

func (s *Server) handleSSHListProcesses(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.Processes != nil) {
		return
	}
	hostID := strings.TrimSpace(r.PathValue("id"))
	if hostID == "" {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "hostId is required"))
		return
	}
	items, err := s.ssh.Processes.ListProcesses(r.Context(), hostID)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"processes": items})
}

func (s *Server) handleSSHSignalProcess(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.Processes != nil) {
		return
	}
	hostID := strings.TrimSpace(r.PathValue("id"))
	var req struct {
		HostID  string `json:"hostId"`
		PID     int    `json:"pid"`
		Signal  string `json:"signal"`
		UseSudo bool   `json:"useSudo"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid process signal request", err))
		return
	}
	if hostID == "" {
		hostID = strings.TrimSpace(req.HostID)
	}
	start := time.Now()
	err := s.ssh.Processes.SignalProcess(r.Context(), hostID, req.PID, req.Signal, req.UseSudo)
	s.recordSSHUIAudit(hostID, "process_signal", "destructive", fmt.Sprintf("pid=%d signal=%s sudo=%v", req.PID, req.Signal, req.UseSudo), time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

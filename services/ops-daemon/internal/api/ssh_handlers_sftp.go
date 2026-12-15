package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path"
	"strings"
	"time"

	sshsftp "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/sftp"
	sshtypes "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

func (s *Server) handleSSHSFTPList(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.SFTP != nil) {
		return
	}
	var req struct {
		HostID     string `json:"hostId"`
		Path       string `json:"path"`
		ShowHidden bool   `json:"showHidden"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid SFTP list request", err))
		return
	}
	if strings.TrimSpace(req.HostID) == "" {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "hostId is required"))
		return
	}
	res, err := s.ssh.SFTP.List(r.Context(), req.HostID, req.Path, req.ShowHidden)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleSSHSFTPStat(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.SFTP != nil) {
		return
	}
	var req struct {
		HostID string `json:"hostId"`
		Path   string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid SFTP stat request", err))
		return
	}
	if strings.TrimSpace(req.HostID) == "" {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "hostId is required"))
		return
	}
	entry, err := s.ssh.SFTP.Stat(r.Context(), req.HostID, req.Path)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, entry)
}

func (s *Server) handleSSHSFTPMkdir(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.SFTP != nil) {
		return
	}
	var req struct {
		HostID    string `json:"hostId"`
		Path      string `json:"path"`
		Recursive *bool  `json:"recursive"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid SFTP mkdir request", err))
		return
	}
	if strings.TrimSpace(req.HostID) == "" {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "hostId is required"))
		return
	}
	recursive := true
	if req.Recursive != nil {
		recursive = *req.Recursive
	}
	start := time.Now()
	err := s.ssh.SFTP.Mkdir(r.Context(), req.HostID, req.Path, recursive)
	s.recordSSHUIAudit(req.HostID, "sftp_mkdir", "mutating", "path="+req.Path, time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "path": req.Path})
}

func (s *Server) handleSSHSFTPRename(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.SFTP != nil) {
		return
	}
	var req struct {
		HostID  string `json:"hostId"`
		OldPath string `json:"oldPath"`
		NewPath string `json:"newPath"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid SFTP rename request", err))
		return
	}
	if strings.TrimSpace(req.HostID) == "" {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "hostId is required"))
		return
	}
	start := time.Now()
	err := s.ssh.SFTP.Rename(r.Context(), req.HostID, req.OldPath, req.NewPath)
	s.recordSSHUIAudit(req.HostID, "sftp_rename", "mutating", fmt.Sprintf("%s -> %s", req.OldPath, req.NewPath), time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleSSHSFTPDelete(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.SFTP != nil) {
		return
	}
	var req struct {
		HostID    string   `json:"hostId"`
		Paths     []string `json:"paths"`
		Recursive bool     `json:"recursive"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid SFTP delete request", err))
		return
	}
	if strings.TrimSpace(req.HostID) == "" {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "hostId is required"))
		return
	}
	start := time.Now()
	err := s.ssh.SFTP.Delete(r.Context(), req.HostID, req.Paths, req.Recursive)
	s.recordSSHUIAudit(req.HostID, "sftp_delete", "destructive", fmt.Sprintf("count=%d recursive=%v", len(req.Paths), req.Recursive), time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deletedCount": len(req.Paths)})
}

func (s *Server) handleSSHSFTPChmodChown(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.SFTP != nil) {
		return
	}
	var req sshsftp.ChmodChownRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid SFTP chmod/chown request", err))
		return
	}
	if strings.TrimSpace(req.HostID) == "" {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "hostId is required"))
		return
	}
	start := time.Now()
	err := s.ssh.SFTP.ChmodChown(r.Context(), req)
	s.recordSSHUIAudit(req.HostID, "sftp_chmod_chown", "mutating", "path="+req.Path, time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleSSHSFTPRead(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.SFTP != nil) {
		return
	}
	var req sshsftp.ReadFileRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid SFTP read request", err))
		return
	}
	if strings.TrimSpace(req.HostID) == "" {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "hostId is required"))
		return
	}
	res, err := s.ssh.SFTP.ReadFile(r.Context(), req)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleSSHSFTPWrite(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.SFTP != nil) {
		return
	}
	var req sshsftp.WriteFileRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid SFTP write request", err))
		return
	}
	if strings.TrimSpace(req.HostID) == "" {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "hostId is required"))
		return
	}
	start := time.Now()
	res, err := s.ssh.SFTP.WriteFile(r.Context(), req)
	// Audit path and size only — never log file content.
	s.recordSSHUIAudit(req.HostID, "sftp_write", "mutating", fmt.Sprintf("path=%s bytes=%d", req.Path, res.SizeBytes), time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleSSHSFTPExtract(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.SFTP != nil) {
		return
	}
	var req sshsftp.ExtractRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid SFTP extract request", err))
		return
	}
	if strings.TrimSpace(req.HostID) == "" {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "hostId is required"))
		return
	}
	start := time.Now()
	err := s.ssh.SFTP.ExtractArchive(r.Context(), req)
	s.recordSSHUIAudit(req.HostID, "sftp_extract", "mutating", "archive="+req.ArchivePath, time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	targetDir := strings.TrimSpace(req.TargetDir)
	if targetDir == "" {
		targetDir = path.Dir(req.ArchivePath)
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "targetDir": targetDir})
}

func (s *Server) handleSSHSFTPPrivilege(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.SFTP != nil) {
		return
	}
	var req sshsftp.SetPrivilegeRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid SFTP privilege request", err))
		return
	}
	if strings.TrimSpace(req.HostID) == "" {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "hostId is required"))
		return
	}
	start := time.Now()
	status, err := s.ssh.SFTP.Pool().SetPrivilege(r.Context(), req.HostID, req.Elevated, req.SudoPassword)
	// Audit elevation state only — NEVER log sudoPassword.
	s.recordSSHUIAudit(req.HostID, "sftp_privilege", "mutating", fmt.Sprintf("elevated=%v", req.Elevated), time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

type startTransferResponse struct {
	sshsftp.TransferJob
	Jobs []sshsftp.TransferJob `json:"jobs"`
}

func writeStartTransferResponse(w http.ResponseWriter, jobs []sshsftp.TransferJob) {
	var primary sshsftp.TransferJob
	if len(jobs) > 0 {
		primary = jobs[0]
	}
	writeJSON(w, http.StatusOK, startTransferResponse{
		TransferJob: primary,
		Jobs:        jobs,
	})
}

func (s *Server) handleSSHSFTPUpload(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.Transfers != nil) {
		return
	}
	var req sshsftp.StartUploadRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid SFTP upload request", err))
		return
	}
	start := time.Now()
	jobs, err := s.ssh.Transfers.StartUpload(r.Context(), req)
	s.recordSSHUIAudit(req.HostID, "sftp_upload", "mutating", fmt.Sprintf("count=%d dir=%s", len(req.LocalPaths), req.RemoteDir), time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeStartTransferResponse(w, jobs)
}

func (s *Server) handleSSHSFTPDownload(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.Transfers != nil) {
		return
	}
	var req sshsftp.StartDownloadRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid SFTP download request", err))
		return
	}
	jobs, err := s.ssh.Transfers.StartDownload(r.Context(), req)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeStartTransferResponse(w, jobs)
}

func (s *Server) handleSSHSFTPCrossTransfer(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.Transfers != nil) {
		return
	}
	var req sshsftp.StartCrossTransferRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid SFTP cross-transfer request", err))
		return
	}
	start := time.Now()
	jobs, err := s.ssh.Transfers.StartCrossTransfer(r.Context(), req)
	s.recordSSHUIAudit(req.SourceHostID, "sftp_cross_transfer", "mutating", fmt.Sprintf("target=%s count=%d", req.TargetHostID, len(req.SourcePaths)), time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeStartTransferResponse(w, jobs)
}

func (s *Server) handleSSHSFTPListTransfers(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.Transfers != nil) {
		return
	}
	hostID := strings.TrimSpace(r.URL.Query().Get("hostId"))
	status := strings.TrimSpace(r.URL.Query().Get("status"))
	jobs, err := s.ssh.Transfers.ListTransfers(r.Context(), hostID, status)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"jobs": jobs})
}

func (s *Server) handleSSHSFTPControlTransfer(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.Transfers != nil) {
		return
	}
	var req struct {
		JobID  string `json:"jobId"`
		Action string `json:"action"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid transfer control request", err))
		return
	}
	jobID := strings.TrimSpace(r.PathValue("id"))
	if jobID == "" {
		jobID = strings.TrimSpace(req.JobID)
	}
	if jobID == "" {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "jobId is required"))
		return
	}
	res, err := s.ssh.Transfers.ControlTransfer(r.Context(), jobID, req.Action)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

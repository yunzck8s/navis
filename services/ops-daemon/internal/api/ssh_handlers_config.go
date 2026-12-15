package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	sshconfig "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/config"
	sshtypes "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

// --- ~/.ssh/config Sources, Rescan, Import & Redacted Export ---

func (s *Server) handleSSHConfigSources(w http.ResponseWriter, _ *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.Config != nil) {
		return
	}
	sources := s.ssh.Config.ListSources()
	if sources == nil {
		sources = []sshtypes.ConfigSource{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"sources": sources})
}

func (s *Server) handleSSHConfigRescan(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.Config != nil && s.store != nil) {
		return
	}
	if err := s.ssh.Config.Rescan(r.Context()); err != nil {
		writeSshErr(w, err)
		return
	}
	recs, err := s.store.ListSSHHosts(r.Context())
	if err != nil {
		writeSshErr(w, err)
		return
	}
	hosts := make([]sshtypes.HostSummary, 0, len(recs))
	for _, rec := range recs {
		hosts = append(hosts, s.toHostSummary(rec))
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"sources": s.ssh.Config.ListSources(),
		"hosts":   hosts,
	})
}

func (s *Server) handleSSHImportHosts(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	var req struct {
		Format            string `json:"format"` // openssh | json
		Content           string `json:"content"`
		GroupID           string `json:"groupId"`
		OverwriteExisting bool   `json:"overwriteExisting"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid import payload", err))
		return
	}
	if strings.TrimSpace(req.Content) == "" {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "import content is required"))
		return
	}

	var inputs []sshtypes.HostSaveInput
	switch strings.ToLower(strings.TrimSpace(req.Format)) {
	case "", "openssh", "ssh_config", "config":
		parsed, err := sshconfig.ParseOpenSSHConfigString(req.Content, "import", "")
		if err != nil {
			writeSshErr(w, err)
			return
		}
		for _, ph := range parsed {
			verify := ph.VerifyHostKey
			authType := "agent"
			if len(ph.IdentityFiles) > 0 {
				authType = "private_key"
			}
			opts := sshtypes.HostOptions{
				IdentityFiles:        ph.IdentityFiles,
				ProxyCommand:         ph.ProxyCommand,
				KeepaliveIntervalSec: ph.ServerAliveInterval,
				KeepaliveCountMax:    ph.ServerAliveCountMax,
				ServerAliveInterval:  ph.ServerAliveInterval,
				ServerAliveCountMax:  ph.ServerAliveCountMax,
				ConnectTimeoutSec:    ph.ConnectTimeoutSec,
				SshConfigAlias:       ph.Alias,
			}
			normalizeHostOptions(&opts)
			inputs = append(inputs, sshtypes.HostSaveInput{
				GroupID:        req.GroupID,
				Source:         "manual",
				Title:          ph.Alias,
				Host:           ph.HostName,
				Port:           ph.Port,
				Username:       ph.User,
				AuthType:       authType,
				ProxyJumpChain: ph.ProxyJump,
				ForwardAgent:   ph.ForwardAgent,
				VerifyHostKey:  &verify,
				Options:        opts,
			})
		}
	case "json":
		list, err := sshconfig.ImportJSONHosts([]byte(req.Content))
		if err != nil {
			writeSshErr(w, err)
			return
		}
		for _, item := range list {
			item.ID = "" // always create fresh IDs on import
			item.Source = "manual"
			if item.GroupID == "" && req.GroupID != "" {
				item.GroupID = req.GroupID
			}
			inputs = append(inputs, item)
		}
	default:
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "unsupported import format (expected openssh or json)"))
		return
	}

	existingManualByTitle := make(map[string]string)
	existingManualByTuple := make(map[string]string)
	if existingRecs, lErr := s.store.ListSSHHosts(r.Context()); lErr == nil {
		for _, rec := range existingRecs {
			if rec.Source != "manual" {
				continue
			}
			if tk := strings.ToLower(strings.TrimSpace(rec.Title)); tk != "" {
				existingManualByTitle[tk] = rec.ID
			}
			tuple := fmt.Sprintf("%s:%d:%s", strings.ToLower(strings.TrimSpace(rec.Host)), rec.Port, strings.TrimSpace(rec.Username))
			existingManualByTuple[tuple] = rec.ID
		}
	}

	start := time.Now()
	imported := make([]sshtypes.HostSummary, 0, len(inputs))
	skipped := 0
	for _, in := range inputs {
		normalizeHostOptions(&in.Options)
		port := in.Port
		if port <= 0 {
			port = 22
		}
		tk := strings.ToLower(strings.TrimSpace(in.Title))
		tuple := fmt.Sprintf("%s:%d:%s", strings.ToLower(strings.TrimSpace(in.Host)), port, strings.TrimSpace(in.Username))
		matchedID := existingManualByTitle[tk]
		if matchedID == "" {
			matchedID = existingManualByTuple[tuple]
		}
		if matchedID != "" {
			if !req.OverwriteExisting {
				skipped++
				continue
			}
			in.ID = matchedID
		}

		saved, err := s.saveSSHHost(r.Context(), in)
		if err != nil {
			s.recordSSHUIAudit("", "import_hosts", "mutating", "format="+req.Format, time.Since(start).Milliseconds(), err)
			writeSshErr(w, err)
			return
		}
		if tk != "" {
			existingManualByTitle[tk] = saved.ID
		}
		existingManualByTuple[tuple] = saved.ID
		imported = append(imported, saved)
	}
	s.recordSSHUIAudit("", "import_hosts", "mutating", "format="+req.Format, time.Since(start).Milliseconds(), nil)
	writeJSON(w, http.StatusOK, map[string]any{
		"imported": imported,
		"skipped":  skipped,
		"warnings": []string{},
		"count":    len(imported),
		"hosts":    imported,
	})
}

func (s *Server) handleSSHExportHosts(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	var req struct {
		Format  string   `json:"format"` // openssh | json
		HostIDs []string `json:"hostIds"`
	}
	if err := decodeOptionalJSON(r, &req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid export payload", err))
		return
	}

	recs, err := s.store.ListSSHHosts(r.Context())
	if err != nil {
		writeSshErr(w, err)
		return
	}
	filter := make(map[string]bool, len(req.HostIDs))
	for _, id := range req.HostIDs {
		filter[id] = true
	}

	summaries := make([]sshtypes.HostSummary, 0, len(recs))
	for _, rec := range recs {
		if len(filter) > 0 && !filter[rec.ID] {
			continue
		}
		summaries = append(summaries, s.toHostSummary(rec))
	}

	format := strings.ToLower(strings.TrimSpace(req.Format))
	if format == "" {
		format = "openssh"
	}

	switch format {
	case "openssh", "ssh_config", "config":
		exportItems := make([]sshconfig.ExportHost, 0, len(summaries))
		for _, h := range summaries {
			var jumpHops []sshtypes.ProxyJumpHop
			for _, spec := range h.ProxyJumpChain {
				var hop sshtypes.ProxyJumpHop
				_ = json.Unmarshal([]byte(`"`+strings.ReplaceAll(spec, `"`, "")+`"`), &hop)
				jumpHops = append(jumpHops, hop)
			}
			opts := h.Options
			normalizeHostOptions(&opts)
			exportItems = append(exportItems, sshconfig.ExportHost{
				Alias:               h.Title,
				HostName:            h.Host,
				User:                h.Username,
				Port:                h.Port,
				IdentityFiles:       opts.IdentityFiles,
				ProxyJump:           jumpHops,
				ProxyCommand:        opts.ProxyCommand,
				ForwardAgent:        h.ForwardAgent,
				ServerAliveInterval: opts.ServerAliveInterval,
				ServerAliveCountMax: opts.ServerAliveCountMax,
				Note:                h.Note,
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"format":          "ssh_config",
			"content":         sshconfig.ExportOpenSSHConfig(exportItems),
			"hostCount":       len(exportItems),
			"count":           len(exportItems),
			"redactedSecrets": true,
		})
	case "json":
		// HostSummary strictly excludes SecretCiphertext / plaintext credentials.
		raw, err := json.MarshalIndent(map[string]any{"hosts": summaries}, "", "  ")
		if err != nil {
			writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInternal, "encode JSON export", err))
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"format":          "json",
			"content":         string(raw),
			"hostCount":       len(summaries),
			"count":           len(summaries),
			"redactedSecrets": true,
		})
	default:
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "unsupported export format (expected openssh or json)"))
	}
}

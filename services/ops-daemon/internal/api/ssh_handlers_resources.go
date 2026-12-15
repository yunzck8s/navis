package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/dialer"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/knownhosts"
	sshtypes "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/vault"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

// --- Groups ---

func (s *Server) handleSSHListGroups(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	recs, err := s.store.ListSSHGroups(r.Context())
	if err != nil {
		writeSshErr(w, err)
		return
	}
	groups := make([]sshtypes.Group, 0, len(recs))
	for _, g := range recs {
		groups = append(groups, sshtypes.Group{
			ID:        g.ID,
			Name:      g.Name,
			ParentID:  g.ParentID,
			Color:     g.Color,
			SortOrder: g.SortOrder,
			CreatedAt: g.CreatedAt,
			UpdatedAt: g.UpdatedAt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"groups": groups})
}

func (s *Server) handleSSHSaveGroup(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	var req sshtypes.Group
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid group payload", err))
		return
	}
	if pathID := r.PathValue("id"); pathID != "" {
		req.ID = pathID
	}
	if strings.TrimSpace(req.ID) == "" {
		req.ID = newRandID("sshgrp")
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "group name is required"))
		return
	}
	if req.ParentID == req.ID {
		req.ParentID = ""
	}
	if err := s.store.UpsertSSHGroup(r.Context(), store.SSHGroup{
		ID:        req.ID,
		Name:      req.Name,
		ParentID:  strings.TrimSpace(req.ParentID),
		Color:     strings.TrimSpace(req.Color),
		SortOrder: req.SortOrder,
	}); err != nil {
		writeSshErr(w, err)
		return
	}
	saved, err := s.store.GetSSHGroup(r.Context(), req.ID)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, sshtypes.Group{
		ID:        saved.ID,
		Name:      saved.Name,
		ParentID:  saved.ParentID,
		Color:     saved.Color,
		SortOrder: saved.SortOrder,
		CreatedAt: saved.CreatedAt,
		UpdatedAt: saved.UpdatedAt,
	})
}

func (s *Server) handleSSHDeleteGroup(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	if err := s.store.DeleteSSHGroup(r.Context(), r.PathValue("id")); err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true, "deleted": true})
}

func (s *Server) handleSSHReorderGroups(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	var req struct {
		Items []sshtypes.GroupReorderItem `json:"items"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid group reorder payload", err))
		return
	}
	items := make([]store.SSHGroupReorder, 0, len(req.Items))
	for _, it := range req.Items {
		items = append(items, store.SSHGroupReorder{
			ID:        it.ID,
			ParentID:  it.ParentID,
			SortOrder: it.SortOrder,
		})
	}
	if err := s.store.ReorderSSHGroups(r.Context(), items); err != nil {
		writeSshErr(w, err)
		return
	}
	recs, err := s.store.ListSSHGroups(r.Context())
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "groups": recs})
}

// --- Identities & Keypair Generation ---

func (s *Server) handleSSHListIdentities(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	recs, err := s.store.ListSSHIdentities(r.Context())
	if err != nil {
		writeSshErr(w, err)
		return
	}
	out := make([]sshtypes.IdentitySummary, 0, len(recs))
	for _, id := range recs {
		out = append(out, toIdentitySummary(id))
	}
	writeJSON(w, http.StatusOK, map[string]any{"identities": out})
}

func (s *Server) handleSSHSaveIdentity(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	var in sshtypes.IdentitySaveInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid identity payload", err))
		return
	}
	if pathID := r.PathValue("id"); pathID != "" {
		in.ID = pathID
	}
	if strings.TrimSpace(in.ID) == "" {
		in.ID = newRandID("sshid")
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "identity name is required"))
		return
	}

	privKey := in.EffectivePrivateKey()
	fingerprint := strings.TrimSpace(in.PublicKeyFingerprint)
	if fingerprint == "" && strings.TrimSpace(privKey) != "" {
		var signer ssh.Signer
		var pErr error
		if in.Passphrase != "" {
			signer, pErr = ssh.ParsePrivateKeyWithPassphrase([]byte(privKey), []byte(in.Passphrase))
		} else {
			signer, pErr = ssh.ParsePrivateKey([]byte(privKey))
		}
		if pErr == nil && signer != nil {
			fingerprint = knownhosts.SHA256Fingerprint(signer.PublicKey())
		}
	}

	var (
		ciphertext     string
		preserveSecret = !in.ClearSecret
	)
	secret := sshtypes.SecretPayload{
		Password:      in.Password,
		PrivateKeyPEM: privKey,
		Passphrase:    in.Passphrase,
	}
	if secret.HasAny() {
		if s.ssh == nil || s.ssh.Vault == nil {
			writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeVaultLocked, "credential vault is locked"))
			return
		}
		raw, err := json.Marshal(secret)
		if err != nil {
			writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInternal, "encode identity secret", err))
			return
		}
		enc, err := s.ssh.Vault.Encrypt(vault.RecordAAD("ssh_identities", in.ID), raw)
		vault.Zeroize(raw)
		if err != nil {
			writeSshErr(w, err)
			return
		}
		ciphertext = enc
		preserveSecret = false
	}

	start := time.Now()
	err := s.store.UpsertSSHIdentity(r.Context(), store.SSHIdentity{
		ID:                   in.ID,
		Name:                 in.Name,
		Kind:                 strings.TrimSpace(in.Kind),
		Username:             strings.TrimSpace(in.Username),
		PublicKeyFingerprint: fingerprint,
		SecretCiphertext:     ciphertext,
	}, preserveSecret)
	s.recordSSHUIAudit("", "save_identity", "mutating", fmt.Sprintf("identity=%s kind=%s", in.ID, in.Kind), time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	saved, err := s.store.GetSSHIdentity(r.Context(), in.ID)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, toIdentitySummary(saved))
}

func (s *Server) handleSSHDeleteIdentity(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	id := r.PathValue("id")
	start := time.Now()
	err := s.store.DeleteSSHIdentity(r.Context(), id)
	s.recordSSHUIAudit("", "delete_identity", "destructive", "identityId="+id, time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true, "deleted": true})
}

func (s *Server) handleSSHGenerateKeyPair(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil && s.ssh != nil && s.ssh.Vault != nil) {
		return
	}
	var req sshtypes.KeyPairGenerateRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid keygen request", err))
		return
	}
	if !s.ssh.Vault.IsUnlocked() {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeVaultLocked, "credential vault must be unlocked to store generated private key"))
		return
	}

	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = "Navis SSH Key"
	}
	comment := strings.TrimSpace(req.Comment)
	if comment == "" {
		comment = name
	}

	privPEM, pubKey, sha256FP, md5FP, alg, err := dialer.GenerateKeyPair(req.Algorithm, comment, req.Passphrase)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	defer vault.Zeroize(privPEM)

	identityID := newRandID("sshid")
	secretJSON, err := json.Marshal(sshtypes.SecretPayload{
		PrivateKeyPEM: string(privPEM),
		Passphrase:    req.Passphrase,
	})
	if err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInternal, "marshal generated key secret", err))
		return
	}
	ciphertext, err := s.ssh.Vault.Encrypt(vault.RecordAAD("ssh_identities", identityID), secretJSON)
	vault.Zeroize(secretJSON)
	if err != nil {
		writeSshErr(w, err)
		return
	}

	start := time.Now()
	err = s.store.UpsertSSHIdentity(r.Context(), store.SSHIdentity{
		ID:                   identityID,
		Name:                 name,
		Kind:                 "private_key",
		Username:             strings.TrimSpace(req.Username),
		PublicKeyFingerprint: sha256FP,
		SecretCiphertext:     ciphertext,
	}, false)
	s.recordSSHUIAudit("", "generate_key", "mutating", fmt.Sprintf("identity=%s alg=%s fp=%s", identityID, alg, sha256FP), time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	saved, err := s.store.GetSSHIdentity(r.Context(), identityID)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, sshtypes.KeyPairResult{
		IdentityID:        identityID,
		Identity:          toIdentitySummary(saved),
		Algorithm:         alg,
		PublicKey:         pubKey,
		SHA256Fingerprint: sha256FP,
		MD5Fingerprint:    md5FP,
	})
}

// --- Known Hosts ---

func (s *Server) handleSSHListKnownHosts(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	recs, err := s.store.ListSSHKnownHosts(r.Context())
	if err != nil {
		writeSshErr(w, err)
		return
	}
	out := make([]sshtypes.KnownHost, 0, len(recs))
	for _, kh := range recs {
		out = append(out, sshtypes.KnownHost{
			HostPort:          kh.HostPort,
			KeyType:           kh.KeyType,
			SHA256Fingerprint: kh.SHA256Fingerprint,
			MD5Fingerprint:    kh.MD5Fingerprint,
			PublicKeyBase64:   kh.PublicKeyBase64,
			FirstTrustedAt:    kh.FirstTrustedAt,
			LastTrustedAt:     kh.LastTrustedAt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"knownHosts": out})
}

func (s *Server) handleSSHDeleteKnownHost(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	hostPort := r.PathValue("hostPort")
	if decoded, err := url.PathUnescape(hostPort); err == nil && decoded != "" {
		hostPort = decoded
	}
	if strings.TrimSpace(hostPort) == "" {
		hostPort = strings.TrimSpace(r.URL.Query().Get("hostPort"))
	}
	if hostPort == "" {
		var req struct {
			HostPort string `json:"hostPort"`
		}
		if err := decodeOptionalJSON(r, &req); err == nil {
			hostPort = strings.TrimSpace(req.HostPort)
		}
	}
	if hostPort == "" {
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "hostPort is required"))
		return
	}
	start := time.Now()
	err := s.store.DeleteSSHKnownHost(r.Context(), hostPort)
	s.recordSSHUIAudit("", "delete_known_host", "destructive", "hostPort="+hostPort, time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true, "deleted": true})
}

// --- Audit Logging ---

var mcpHostIDRegex = regexp.MustCompile(`"hostId"\s*:\s*"([^"]+)"`)

func (s *Server) recordSSHUIAudit(hostID, action, riskTier, targetSummary string, durationMs int64, err error) {
	if s.store == nil {
		return
	}
	resultSummary := "ok"
	errText := ""
	if err != nil {
		errText = err.Error()
		resultSummary = truncateAuditStr(errText, 500)
	}
	entry := store.AuditLog{
		SessionID:     "ssh-ui:" + hostID,
		Actor:         "ui",
		Action:        "ssh.ui." + action,
		ToolName:      "ssh_ui_" + action,
		RiskLevel:     riskTier,
		Decision:      "ui_confirmed",
		InputSummary:  truncateAuditStr(targetSummary, 1000),
		OutputSummary: resultSummary,
		DurationMs:    durationMs,
		ErrorText:     errText,
		CreatedAt:     time.Now().UTC(),
	}
	_, _ = s.store.InsertAuditLog(context.Background(), entry)
	if s.bus != nil {
		s.bus.Publish(eventbus.Event{
			Type:      eventbus.EventAuditLogged,
			SessionID: entry.SessionID,
			Payload:   entry,
		})
	}
}

func (s *Server) handleSSHAuditLogs(w http.ResponseWriter, r *http.Request) {
	if s.store == nil {
		writeJSON(w, http.StatusOK, map[string]any{"entries": []sshtypes.SshAuditEntry{}})
		return
	}
	hostFilter := strings.TrimSpace(r.URL.Query().Get("hostId"))
	actorFilter := strings.TrimSpace(r.URL.Query().Get("actor"))
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 {
		limit = 100
	}
	if limit > 500 {
		limit = 500
	}
	fetchLimit := limit * 4
	if fetchLimit < 500 {
		fetchLimit = 500
	}
	rawLogs, err := s.store.ListAuditLogs(r.Context(), "", fetchLimit)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	entries := make([]sshtypes.SshAuditEntry, 0, limit)
	for _, l := range rawLogs {
		if !strings.HasPrefix(l.ToolName, "ssh_") {
			continue
		}
		entryHostID := ""
		if strings.HasPrefix(l.SessionID, "ssh-ui:") {
			entryHostID = strings.TrimPrefix(l.SessionID, "ssh-ui:")
		} else if m := mcpHostIDRegex.FindStringSubmatch(l.InputSummary); len(m) == 2 {
			entryHostID = m[1]
		}
		if hostFilter != "" && entryHostID != hostFilter {
			continue
		}
		actor := "mcp"
		if strings.HasPrefix(l.ToolName, "ssh_ui_") || l.Actor == "ui" {
			actor = "ui"
		}
		if actorFilter != "" && actor != actorFilter {
			continue
		}
		entries = append(entries, sshtypes.SshAuditEntry{
			ID:            l.ID,
			Actor:         actor,
			HostID:        entryHostID,
			ToolName:      l.ToolName,
			RiskTier:      l.RiskLevel,
			Decision:      l.Decision,
			ArgsSummary:   l.InputSummary,
			ResultSummary: l.OutputSummary,
			ErrorText:     l.ErrorText,
			DurationMs:    l.DurationMs,
			CreatedAt:     l.CreatedAt.UTC().Format(time.RFC3339),
		})
		if len(entries) >= limit {
			break
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"entries": entries})
}

func toIdentitySummary(id store.SSHIdentity) sshtypes.IdentitySummary {
	return sshtypes.IdentitySummary{
		ID:                   id.ID,
		Name:                 id.Name,
		Kind:                 id.Kind,
		Username:             id.Username,
		PublicKeyFingerprint: id.PublicKeyFingerprint,
		HasSecret:            id.HasSecret,
		CreatedAt:            id.CreatedAt,
		UpdatedAt:            id.UpdatedAt,
	}
}

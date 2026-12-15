package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	sshconfig "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/config"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/dialer"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/knownhosts"
	sshmonitor "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/monitor"
	sshpty "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/pty"
	sshsftp "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/sftp"
	sshstream "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/stream"
	sshtunnel "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/tunnel"
	sshtypes "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/vault"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

// SSHDeps bundles all pure-Go SSH engine components exposed STRICTLY on controlMux.
type SSHDeps struct {
	Vault      *vault.Envelope
	Config     *sshconfig.Manager
	KnownHosts *knownhosts.Verifier
	Dialer     *dialer.HostConnectionManager
	PTY        *sshpty.Manager
	WSHub      *sshstream.WSHub
	SFTP       *sshsftp.Service
	Transfers  *sshsftp.TransferManager
	Monitor    *sshmonitor.Scheduler
	Processes  *sshmonitor.ProcessManager
	Tunnels    *sshtunnel.Manager
}

func (s *Server) registerSSHRoutes() {
	// SECURITY INVARIANT: Register /api/ssh/* and /ws/ssh ONLY on s.controlMux.
	// NEVER register them on s.gatewayMux so the Micro-VM remains strictly isolated
	// with zero access to host SSH credentials or control endpoints.

	// Vault unlock / status / lock
	s.controlMux.Handle("POST /api/ssh/vault/unlock", s.requireAuth(s.handleSSHVaultUnlock))
	s.controlMux.Handle("GET /api/ssh/vault/status", s.requireAuth(s.handleSSHVaultStatus))
	s.controlMux.Handle("POST /api/ssh/vault/lock", s.requireAuth(s.handleSSHVaultLock))

	// Stream leases, /ws/ssh data plane, OS-resume reestablish
	s.controlMux.Handle("POST /api/ssh/stream-leases", s.requireAuth(s.handleSSHIssueStreamLease))
	s.controlMux.Handle("POST /api/ssh/reestablish", s.requireAuth(s.handleSSHReestablish))
	s.controlMux.HandleFunc("/ws/ssh", s.handleSSHWS)

	// Hosts CRUD, duplicate, test, ping, disconnect
	s.controlMux.Handle("GET /api/ssh/hosts", s.requireAuth(s.handleSSHListHosts))
	s.controlMux.Handle("POST /api/ssh/hosts", s.requireAuth(s.handleSSHSaveHost))
	s.controlMux.Handle("PUT /api/ssh/hosts/{id}", s.requireAuth(s.handleSSHSaveHost))
	s.controlMux.Handle("DELETE /api/ssh/hosts/{id}", s.requireAuth(s.handleSSHDeleteHost))
	s.controlMux.Handle("POST /api/ssh/hosts/{id}/duplicate", s.requireAuth(s.handleSSHDuplicateHost))
	s.controlMux.Handle("POST /api/ssh/hosts/test", s.requireAuth(s.handleSSHTestConnection))
	s.controlMux.Handle("POST /api/ssh/hosts/{id}/test", s.requireAuth(s.handleSSHTestConnection))
	s.controlMux.Handle("POST /api/ssh/hosts/ping", s.requireAuth(s.handleSSHPingHosts))
	s.controlMux.Handle("POST /api/ssh/hosts/{id}/disconnect", s.requireAuth(s.handleSSHDisconnectHost))

	// Groups CRUD & reorder
	s.controlMux.Handle("GET /api/ssh/groups", s.requireAuth(s.handleSSHListGroups))
	s.controlMux.Handle("POST /api/ssh/groups", s.requireAuth(s.handleSSHSaveGroup))
	s.controlMux.Handle("PUT /api/ssh/groups/{id}", s.requireAuth(s.handleSSHSaveGroup))
	s.controlMux.Handle("DELETE /api/ssh/groups/{id}", s.requireAuth(s.handleSSHDeleteGroup))
	s.controlMux.Handle("POST /api/ssh/groups/reorder", s.requireAuth(s.handleSSHReorderGroups))

	// Identities CRUD & keypair generation
	s.controlMux.Handle("GET /api/ssh/identities", s.requireAuth(s.handleSSHListIdentities))
	s.controlMux.Handle("POST /api/ssh/identities", s.requireAuth(s.handleSSHSaveIdentity))
	s.controlMux.Handle("PUT /api/ssh/identities/{id}", s.requireAuth(s.handleSSHSaveIdentity))
	s.controlMux.Handle("DELETE /api/ssh/identities/{id}", s.requireAuth(s.handleSSHDeleteIdentity))
	s.controlMux.Handle("POST /api/ssh/identities/generate-key", s.requireAuth(s.handleSSHGenerateKeyPair))

	// Known Hosts
	s.controlMux.Handle("GET /api/ssh/known-hosts", s.requireAuth(s.handleSSHListKnownHosts))
	s.controlMux.Handle("DELETE /api/ssh/known-hosts/{hostPort}", s.requireAuth(s.handleSSHDeleteKnownHost))
	s.controlMux.Handle("DELETE /api/ssh/known-hosts", s.requireAuth(s.handleSSHDeleteKnownHost))

	// ~/.ssh/config sources, rescan, import, export, audit
	s.controlMux.Handle("GET /api/ssh/config/sources", s.requireAuth(s.handleSSHConfigSources))
	s.controlMux.Handle("POST /api/ssh/config/rescan", s.requireAuth(s.handleSSHConfigRescan))
	s.controlMux.Handle("POST /api/ssh/import", s.requireAuth(s.handleSSHImportHosts))
	s.controlMux.Handle("POST /api/ssh/export", s.requireAuth(s.handleSSHExportHosts))
	s.controlMux.Handle("GET /api/ssh/audit", s.requireAuth(s.handleSSHAuditLogs))

	// M2 SFTP file operations, privilege elevation & transfer engine (STRICTLY controlMux)
	s.controlMux.Handle("POST /api/ssh/sftp/list", s.requireAuth(s.handleSSHSFTPList))
	s.controlMux.Handle("POST /api/ssh/sftp/stat", s.requireAuth(s.handleSSHSFTPStat))
	s.controlMux.Handle("POST /api/ssh/sftp/mkdir", s.requireAuth(s.handleSSHSFTPMkdir))
	s.controlMux.Handle("POST /api/ssh/sftp/rename", s.requireAuth(s.handleSSHSFTPRename))
	s.controlMux.Handle("POST /api/ssh/sftp/delete", s.requireAuth(s.handleSSHSFTPDelete))
	s.controlMux.Handle("POST /api/ssh/sftp/chmod-chown", s.requireAuth(s.handleSSHSFTPChmodChown))
	s.controlMux.Handle("POST /api/ssh/sftp/read", s.requireAuth(s.handleSSHSFTPRead))
	s.controlMux.Handle("POST /api/ssh/sftp/write", s.requireAuth(s.handleSSHSFTPWrite))
	s.controlMux.Handle("POST /api/ssh/sftp/extract", s.requireAuth(s.handleSSHSFTPExtract))
	s.controlMux.Handle("POST /api/ssh/sftp/privilege", s.requireAuth(s.handleSSHSFTPPrivilege))
	s.controlMux.Handle("POST /api/ssh/sftp/upload", s.requireAuth(s.handleSSHSFTPUpload))
	s.controlMux.Handle("POST /api/ssh/sftp/download", s.requireAuth(s.handleSSHSFTPDownload))
	s.controlMux.Handle("POST /api/ssh/sftp/cross-transfer", s.requireAuth(s.handleSSHSFTPCrossTransfer))
	s.controlMux.Handle("GET /api/ssh/sftp/transfers", s.requireAuth(s.handleSSHSFTPListTransfers))
	s.controlMux.Handle("POST /api/ssh/sftp/transfers/{id}/control", s.requireAuth(s.handleSSHSFTPControlTransfer))
	s.controlMux.Handle("POST /api/ssh/sftp/transfers/control", s.requireAuth(s.handleSSHSFTPControlTransfer))

	// M2 Agentless Process Manager (STRICTLY controlMux)
	s.controlMux.Handle("GET /api/ssh/hosts/{id}/processes", s.requireAuth(s.handleSSHListProcesses))
	s.controlMux.Handle("POST /api/ssh/hosts/{id}/processes/signal", s.requireAuth(s.handleSSHSignalProcess))

	// M3 Tunnels, Quick Commands, Bookmarks & Command History (STRICTLY controlMux)
	s.controlMux.Handle("GET /api/ssh/tunnels", s.requireAuth(s.handleSSHListTunnels))
	s.controlMux.Handle("POST /api/ssh/tunnels", s.requireAuth(s.handleSSHSaveTunnel))
	s.controlMux.Handle("PUT /api/ssh/tunnels/{id}", s.requireAuth(s.handleSSHSaveTunnel))
	s.controlMux.Handle("DELETE /api/ssh/tunnels/{id}", s.requireAuth(s.handleSSHDeleteTunnel))
	s.controlMux.Handle("POST /api/ssh/tunnels/{id}/start", s.requireAuth(s.handleSSHStartTunnel))
	s.controlMux.Handle("POST /api/ssh/tunnels/{id}/stop", s.requireAuth(s.handleSSHStopTunnel))

	s.controlMux.Handle("GET /api/ssh/quick-commands", s.requireAuth(s.handleSSHListQuickCommands))
	s.controlMux.Handle("POST /api/ssh/quick-commands", s.requireAuth(s.handleSSHSaveQuickCommand))
	s.controlMux.Handle("PUT /api/ssh/quick-commands/{id}", s.requireAuth(s.handleSSHSaveQuickCommand))
	s.controlMux.Handle("DELETE /api/ssh/quick-commands/{id}", s.requireAuth(s.handleSSHDeleteQuickCommand))

	s.controlMux.Handle("GET /api/ssh/bookmarks", s.requireAuth(s.handleSSHListBookmarks))
	s.controlMux.Handle("POST /api/ssh/bookmarks", s.requireAuth(s.handleSSHSaveBookmark))
	s.controlMux.Handle("PUT /api/ssh/bookmarks/{id}", s.requireAuth(s.handleSSHSaveBookmark))
	s.controlMux.Handle("DELETE /api/ssh/bookmarks/{id}", s.requireAuth(s.handleSSHDeleteBookmark))

	s.controlMux.Handle("GET /api/ssh/command-history", s.requireAuth(s.handleSSHListCommandHistory))
	s.controlMux.Handle("GET /api/ssh/history", s.requireAuth(s.handleSSHListCommandHistory))
}

func (s *Server) sshUnavailable(w http.ResponseWriter, ready bool) bool {
	if s.ssh != nil && ready {
		return false
	}
	writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeDaemonDisconnected, "SSH engine not configured"))
	return true
}

// --- Stream Leases, /ws/ssh, Reestablish ---

func (s *Server) handleSSHIssueStreamLease(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.WSHub != nil) {
		return
	}
	var req struct {
		HostID string `json:"hostId"`
	}
	if err := decodeOptionalJSON(r, &req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid stream lease request", err))
		return
	}

	host := strings.TrimSpace(r.Host)
	if host == "" {
		host = s.controlAddr
	}
	if host == "" {
		host = "127.0.0.1"
	}
	scheme := "ws"
	if r.TLS != nil {
		scheme = "wss"
	}
	wsURL := scheme + "://" + host + "/ws/ssh"

	lease, err := s.ssh.WSHub.IssueStreamLease(req.HostID, wsURL)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, lease)
}

func (s *Server) handleSSHWS(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.WSHub != nil) {
		return
	}
	s.ssh.WSHub.HandleWS(w, r)
}

func (s *Server) handleSSHReestablish(w http.ResponseWriter, _ *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.Dialer != nil) {
		return
	}
	s.ssh.Dialer.ReestablishAll()
	if s.ssh.Tunnels != nil {
		go s.ssh.Tunnels.ReestablishAll()
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":                 true,
		"reconnectedHostIds": []string{},
		"failed":             map[string]string{},
	})
}

// --- Hosts ---

func (s *Server) handleSSHListHosts(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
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
	writeJSON(w, http.StatusOK, map[string]any{"hosts": hosts})
}

func (s *Server) handleSSHSaveHost(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	var in sshtypes.HostSaveInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid host payload", err))
		return
	}
	if pathID := r.PathValue("id"); pathID != "" {
		in.ID = pathID
	}
	start := time.Now()
	summary, err := s.saveSSHHost(r.Context(), in)
	s.recordSSHUIAudit(summary.ID, "save_host", "mutating", fmt.Sprintf("host=%s:%d", in.Host, in.Port), time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, summary)
}

func (s *Server) saveSSHHost(ctx context.Context, in sshtypes.HostSaveInput) (sshtypes.HostSummary, error) {
	in.Host = strings.TrimSpace(in.Host)
	if in.Host == "" {
		return sshtypes.HostSummary{}, sshtypes.NewError(sshtypes.ErrCodeInvalid, "host is required")
	}
	if strings.TrimSpace(in.ID) == "" {
		in.ID = newRandID("sshhost")
	}
	if strings.TrimSpace(in.Title) == "" {
		in.Title = in.Host
	}
	port := in.Port
	if port <= 0 {
		port = 22
	}
	if port > 65535 {
		return sshtypes.HostSummary{}, sshtypes.NewError(sshtypes.ErrCodeInvalid, "port must be between 1 and 65535")
	}
	if len(in.ProxyJumpChain) > dialer.MaxProxyJumpHops {
		return sshtypes.HostSummary{}, sshtypes.NewError(sshtypes.ErrCodeInvalid, fmt.Sprintf("proxyJumpChain exceeds maximum of %d hops", dialer.MaxProxyJumpHops))
	}

	verifyHostKey := true
	if in.VerifyHostKey != nil {
		verifyHostKey = *in.VerifyHostKey
	}

	var (
		ciphertext     string
		preserveSecret = !in.ClearSecret
	)
	secret := sshtypes.SecretPayload{
		Password:      in.Password,
		PrivateKeyPEM: in.EffectivePrivateKey(),
		Passphrase:    in.Passphrase,
	}
	if secret.HasAny() {
		if s.ssh == nil || s.ssh.Vault == nil {
			return sshtypes.HostSummary{}, sshtypes.NewError(sshtypes.ErrCodeVaultLocked, "credential vault is locked")
		}
		raw, err := json.Marshal(secret)
		if err != nil {
			return sshtypes.HostSummary{}, sshtypes.WrapError(sshtypes.ErrCodeInternal, "encode host secret", err)
		}
		enc, err := s.ssh.Vault.Encrypt(vault.RecordAAD("ssh_hosts", in.ID), raw)
		vault.Zeroize(raw)
		if err != nil {
			return sshtypes.HostSummary{}, err
		}
		ciphertext = enc
		preserveSecret = false
	}

	extJSON := json.RawMessage("{}")
	if in.ExternalCred != nil {
		if b, err := json.Marshal(in.ExternalCred); err == nil {
			extJSON = b
		}
	}
	jumpJSON := json.RawMessage("[]")
	if len(in.ProxyJumpChain) > 0 {
		if b, err := json.Marshal(in.ProxyJumpChain); err == nil {
			jumpJSON = b
		}
	}
	normalizeHostOptions(&in.Options)
	optsJSON, _ := json.Marshal(in.Options)

	source := strings.TrimSpace(in.Source)
	if source == "" {
		source = "manual"
	}
	authType := strings.TrimSpace(in.AuthType)
	if authType == "" {
		if in.EffectivePrivateKey() != "" || len(in.Options.IdentityFiles) > 0 || in.Options.IdentityFilePath != "" {
			authType = "private_key"
		} else if in.Password != "" {
			authType = "password"
		} else if in.IdentityID != "" {
			authType = "identity"
		} else {
			authType = "private_key"
		}
	}

	rec := store.SSHHost{
		ID:                 in.ID,
		GroupID:            strings.TrimSpace(in.GroupID),
		Source:             source,
		Title:              strings.TrimSpace(in.Title),
		Host:               in.Host,
		Port:               port,
		Username:           strings.TrimSpace(in.Username),
		AuthType:           authType,
		IdentityID:         strings.TrimSpace(in.IdentityID),
		ExternalCredJSON:   extJSON,
		SecretCiphertext:   ciphertext,
		ProxyJumpChainJSON: jumpJSON,
		ProxyURL:           strings.TrimSpace(in.ProxyURL),
		DisableProxy:       in.DisableProxy,
		ForwardAgent:       in.ForwardAgent,
		VerifyHostKey:      verifyHostKey,
		EnvTag:             strings.ToLower(strings.TrimSpace(in.EnvTag)),
		ColorAccent:        strings.TrimSpace(in.ColorAccent),
		Favorite:           in.Favorite,
		OptionsJSON:        optsJSON,
		Note:               in.Note,
	}

	if err := s.store.UpsertSSHHost(ctx, rec, preserveSecret); err != nil {
		return sshtypes.HostSummary{}, err
	}
	saved, err := s.store.GetSSHHost(ctx, rec.ID)
	if err != nil {
		return sshtypes.HostSummary{}, err
	}
	return s.toHostSummary(saved), nil
}

func (s *Server) handleSSHDeleteHost(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	id := r.PathValue("id")
	if s.ssh != nil && s.ssh.Tunnels != nil {
		s.ssh.Tunnels.StopByHost(id)
	}
	if s.ssh != nil && s.ssh.SFTP != nil && s.ssh.SFTP.Pool() != nil {
		_, _ = s.ssh.SFTP.Pool().SetPrivilege(r.Context(), id, false, "")
	}
	if s.ssh != nil && s.ssh.Dialer != nil {
		s.ssh.Dialer.Disconnect(id)
	}
	start := time.Now()
	err := s.store.SoftDeleteSSHHost(r.Context(), id)
	s.recordSSHUIAudit(id, "delete_host", "destructive", "hostId="+id, time.Since(start).Milliseconds(), err)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true, "deleted": true})
}

func (s *Server) handleSSHDuplicateHost(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.store != nil) {
		return
	}
	var req struct {
		Title string `json:"title"`
	}
	_ = decodeOptionalJSON(r, &req)

	orig, err := s.store.GetSSHHost(r.Context(), r.PathValue("id"))
	if err != nil {
		writeSshErr(w, err)
		return
	}
	dup := orig
	dup.ID = newRandID("sshhost")
	dup.Source = "manual"
	dup.SourcePath = ""
	dup.Title = strings.TrimSpace(req.Title)
	if dup.Title == "" {
		dup.Title = orig.Title + " (Copy)"
	}
	dup.LastConnectedAt = nil
	dup.ConnectCount = 0
	dup.CreatedAt = time.Time{}
	dup.UpdatedAt = time.Time{}

	if orig.SecretCiphertext != "" {
		if s.ssh == nil || s.ssh.Vault == nil {
			writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeVaultLocked, "credential vault is locked"))
			return
		}
		plain, err := s.ssh.Vault.Decrypt(vault.RecordAAD("ssh_hosts", orig.ID), orig.SecretCiphertext)
		if err != nil {
			writeSshErr(w, err)
			return
		}
		reEnc, err := s.ssh.Vault.Encrypt(vault.RecordAAD("ssh_hosts", dup.ID), plain)
		vault.Zeroize(plain)
		if err != nil {
			writeSshErr(w, err)
			return
		}
		dup.SecretCiphertext = reEnc
	}

	if err := s.store.UpsertSSHHost(r.Context(), dup, false); err != nil {
		writeSshErr(w, err)
		return
	}
	saved, err := s.store.GetSSHHost(r.Context(), dup.ID)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, s.toHostSummary(saved))
}

func (s *Server) handleSSHTestConnection(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.Dialer != nil) {
		return
	}
	var req struct {
		HostID        string                  `json:"hostId"`
		Draft         *sshtypes.HostSaveInput `json:"draft"`
		HostObj       json.RawMessage         `json:"host"`
		Port          int                     `json:"port"`
		Username      string                  `json:"username"`
		AuthType      string                  `json:"authType"`
		IdentityID    string                  `json:"identityId"`
		Password      string                  `json:"password"`
		PrivateKey    string                  `json:"privateKey"`
		PrivateKeyPEM string                  `json:"privateKeyPem"`
		Passphrase    string                  `json:"passphrase"`
		ProxyJump     []sshtypes.ProxyJumpHop `json:"proxyJumpChain"`
		ProxyURL      string                  `json:"proxyUrl"`
		DisableProxy  bool                    `json:"disableProxy"`
		VerifyHostKey *bool                   `json:"verifyHostKey"`
		Options       sshtypes.HostOptions    `json:"options"`
		TimeoutMs     int                     `json:"timeoutMs"`
	}
	if err := decodeOptionalJSON(r, &req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid test request", err))
		return
	}
	testCtx := r.Context()
	if req.TimeoutMs > 0 {
		ms := clampRequestTimeoutMs(req.TimeoutMs)
		var cancel context.CancelFunc
		testCtx, cancel = context.WithTimeout(testCtx, time.Duration(ms)*time.Millisecond)
		defer cancel()
	}
	hostID := r.PathValue("id")
	if hostID == "" {
		hostID = strings.TrimSpace(req.HostID)
	}
	draft := req.Draft
	if draft == nil && len(req.HostObj) > 0 {
		trimmed := strings.TrimSpace(string(req.HostObj))
		if strings.HasPrefix(trimmed, "{") {
			var parsed sshtypes.HostSaveInput
			if err := json.Unmarshal(req.HostObj, &parsed); err == nil && strings.TrimSpace(parsed.Host) != "" {
				draft = &parsed
			}
		} else {
			var hostStr string
			if err := json.Unmarshal(req.HostObj, &hostStr); err == nil && strings.TrimSpace(hostStr) != "" {
				draft = &sshtypes.HostSaveInput{
					ID:             hostID,
					Host:           hostStr,
					Port:           req.Port,
					Username:       req.Username,
					AuthType:       req.AuthType,
					IdentityID:     req.IdentityID,
					Password:       req.Password,
					PrivateKey:     req.PrivateKey,
					PrivateKeyPEM:  req.PrivateKeyPEM,
					Passphrase:     req.Passphrase,
					ProxyJumpChain: req.ProxyJump,
					ProxyURL:       req.ProxyURL,
					DisableProxy:   req.DisableProxy,
					VerifyHostKey:  req.VerifyHostKey,
					Options:        req.Options,
				}
			}
		}
	}
	res := s.ssh.Dialer.TestConnection(testCtx, dialer.TestConnectionInput{
		HostID: hostID,
		Draft:  draft,
	})
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleSSHPingHosts(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.Dialer != nil) {
		return
	}
	var req struct {
		HostIDs   []string `json:"hostIds"`
		TimeoutMs int      `json:"timeoutMs"`
	}
	if err := decodeOptionalJSON(r, &req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid ping request", err))
		return
	}
	pingCtx := r.Context()
	if req.TimeoutMs > 0 {
		ms := clampRequestTimeoutMs(req.TimeoutMs)
		var cancel context.CancelFunc
		pingCtx, cancel = context.WithTimeout(pingCtx, time.Duration(ms)*time.Millisecond)
		defer cancel()
	}
	results, err := s.ssh.Dialer.PingHosts(pingCtx, req.HostIDs)
	if err != nil {
		writeSshErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}

func clampRequestTimeoutMs(ms int) int {
	if ms < 500 {
		return 500
	}
	if ms > 120_000 {
		return 120_000
	}
	return ms
}

func (s *Server) handleSSHDisconnectHost(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.Dialer != nil) {
		return
	}
	id := r.PathValue("id")
	if s.ssh.SFTP != nil && s.ssh.SFTP.Pool() != nil {
		_, _ = s.ssh.SFTP.Pool().SetPrivilege(r.Context(), id, false, "")
	}
	s.ssh.Dialer.Disconnect(id)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

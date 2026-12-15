package api

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	sshtypes "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/vault"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

const eventSSHVaultState = "ssh.vault.state"

// --- Vault ---

func (s *Server) handleSSHVaultUnlock(w http.ResponseWriter, r *http.Request) {
	if s.sshUnavailable(w, s.ssh != nil && s.ssh.Vault != nil) {
		return
	}
	var req struct {
		DEKBase64 string `json:"dekBase64"`
		DEK       string `json:"dek"`
		DEKHex    string `json:"dekHex"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "invalid unlock request", err))
		return
	}

	var (
		rawDEK []byte
		err    error
	)
	switch {
	case strings.TrimSpace(req.DEKBase64) != "":
		rawDEK, err = base64.StdEncoding.DecodeString(strings.TrimSpace(req.DEKBase64))
	case strings.TrimSpace(req.DEK) != "":
		rawDEK, err = base64.StdEncoding.DecodeString(strings.TrimSpace(req.DEK))
	case strings.TrimSpace(req.DEKHex) != "":
		rawDEK, err = hex.DecodeString(strings.TrimSpace(req.DEKHex))
	default:
		writeSshErr(w, sshtypes.NewError(sshtypes.ErrCodeInvalid, "dekBase64 is required"))
		return
	}
	if err != nil {
		writeSshErr(w, sshtypes.WrapError(sshtypes.ErrCodeInvalid, "malformed DEK encoding", err))
		return
	}
	defer vault.Zeroize(rawDEK)

	if err := s.ssh.Vault.Unlock(rawDEK); err != nil {
		writeSshErr(w, err)
		return
	}
	if s.bus != nil {
		s.bus.Publish(eventbus.Event{
			Type: eventSSHVaultState,
			Payload: map[string]any{
				"type":      "vault.status",
				"unlocked":  true,
				"timestamp": time.Now().UTC().Format(time.RFC3339),
			},
		})
	}
	if s.ssh.Tunnels != nil {
		go s.ssh.Tunnels.StartAutoTunnels(context.Background(), "")
	}
	writeJSON(w, http.StatusOK, map[string]bool{"unlocked": true})
}

func (s *Server) handleSSHVaultStatus(w http.ResponseWriter, _ *http.Request) {
	unlocked := s.ssh != nil && s.ssh.Vault != nil && s.ssh.Vault.IsUnlocked()
	writeJSON(w, http.StatusOK, map[string]bool{"unlocked": unlocked})
}

func (s *Server) handleSSHVaultLock(w http.ResponseWriter, _ *http.Request) {
	if s.ssh != nil && s.ssh.Vault != nil {
		s.ssh.Vault.Lock()
	}
	if s.bus != nil {
		s.bus.Publish(eventbus.Event{
			Type: eventSSHVaultState,
			Payload: map[string]any{
				"type":      "vault.status",
				"unlocked":  false,
				"timestamp": time.Now().UTC().Format(time.RFC3339),
			},
		})
	}
	writeJSON(w, http.StatusOK, map[string]bool{"unlocked": false})
}

// --- DTO Projection & Structured SSH Error Envelope ---

func (s *Server) toHostSummary(rec store.SSHHost) sshtypes.HostSummary {
	var ext *sshtypes.ExternalCredRef
	if len(rec.ExternalCredJSON) > 0 && string(rec.ExternalCredJSON) != "{}" {
		var tmp sshtypes.ExternalCredRef
		if err := json.Unmarshal(rec.ExternalCredJSON, &tmp); err == nil && (tmp.Provider != "" || tmp.Reference != "" || tmp.Ref != "") {
			ext = &tmp
		}
	}
	rawHops := make([]sshtypes.ProxyJumpHop, 0)
	if len(rec.ProxyJumpChainJSON) > 0 {
		_ = json.Unmarshal(rec.ProxyJumpChainJSON, &rawHops)
	}
	hops := make([]string, 0, len(rawHops))
	for _, h := range rawHops {
		if spec := h.String(); spec != "" {
			hops = append(hops, spec)
		}
	}
	var opts sshtypes.HostOptions
	if len(rec.OptionsJSON) > 0 {
		_ = json.Unmarshal(rec.OptionsJSON, &opts)
	}
	normalizeHostOptions(&opts)

	status := sshtypes.HostStatusDisconnected
	statusMsg := ""
	var latencyMs *int64
	if s.ssh != nil && s.ssh.Dialer != nil {
		rt := s.ssh.Dialer.GetHostState(rec.ID)
		if rt.Status != "" {
			status = rt.Status
		}
		statusMsg = rt.StatusMessage
		latencyMs = rt.LatencyMs
	}

	return sshtypes.HostSummary{
		ID:              rec.ID,
		GroupID:         rec.GroupID,
		Source:          rec.Source,
		SourcePath:      rec.SourcePath,
		Title:           rec.Title,
		Host:            rec.Host,
		Port:            rec.Port,
		Username:        rec.Username,
		AuthType:        rec.AuthType,
		IdentityID:      rec.IdentityID,
		ExternalCred:    ext,
		HasSecret:       rec.HasSecret,
		ProxyJumpChain:  hops,
		ProxyURL:        rec.ProxyURL,
		DisableProxy:    rec.DisableProxy,
		ForwardAgent:    rec.ForwardAgent,
		VerifyHostKey:   rec.VerifyHostKey,
		EnvTag:          rec.EnvTag,
		ColorAccent:     rec.ColorAccent,
		Favorite:        rec.Favorite,
		LastConnectedAt: rec.LastConnectedAt,
		ConnectCount:    rec.ConnectCount,
		Options:         opts,
		Note:            rec.Note,
		Status:          status,
		StatusMessage:   statusMsg,
		LatencyMs:       latencyMs,
		CreatedAt:       rec.CreatedAt,
		UpdatedAt:       rec.UpdatedAt,
	}
}

func classifySshErr(err error) sshtypes.ErrorResponse {
	if se, ok := sshtypes.AsError(err); ok {
		return se.ToResponse()
	}
	msg := err.Error()
	low := strings.ToLower(msg)

	code := sshtypes.ErrCodeInternal
	switch {
	case errors.Is(err, store.ErrNotFound) || strings.Contains(low, "not found"):
		code = sshtypes.ErrCodeNotFound
	case errors.Is(err, context.DeadlineExceeded) || strings.Contains(low, "timed out") || strings.Contains(low, "timeout"):
		code = sshtypes.ErrCodeTimeout
	case strings.Contains(low, "vault") && strings.Contains(low, "locked"):
		code = sshtypes.ErrCodeVaultLocked
	case isValidationErr(low):
		code = sshtypes.ErrCodeInvalid
	}

	return sshtypes.ErrorResponse{
		Error:      msg,
		Message:    msg,
		Code:       code,
		HTTPStatus: sshtypes.DefaultHTTPStatus(code),
		Retryable:  sshtypes.IsRetryableCode(code),
	}
}

func normalizeHostOptions(opts *sshtypes.HostOptions) {
	if opts == nil {
		return
	}
	if opts.IdentityFilePath == "" && len(opts.IdentityFiles) > 0 {
		opts.IdentityFilePath = opts.IdentityFiles[0]
	} else if opts.IdentityFilePath != "" {
		found := false
		for _, p := range opts.IdentityFiles {
			if p == opts.IdentityFilePath {
				found = true
				break
			}
		}
		if !found {
			opts.IdentityFiles = append([]string{opts.IdentityFilePath}, opts.IdentityFiles...)
		}
	}
	if opts.KeepaliveIntervalSec == 0 && opts.ServerAliveInterval > 0 {
		opts.KeepaliveIntervalSec = opts.ServerAliveInterval
	} else if opts.ServerAliveInterval == 0 && opts.KeepaliveIntervalSec > 0 {
		opts.ServerAliveInterval = opts.KeepaliveIntervalSec
	}
	if opts.KeepaliveCountMax == 0 && opts.ServerAliveCountMax > 0 {
		opts.KeepaliveCountMax = opts.ServerAliveCountMax
	} else if opts.ServerAliveCountMax == 0 && opts.KeepaliveCountMax > 0 {
		opts.ServerAliveCountMax = opts.KeepaliveCountMax
	}
}

func writeSshErr(w http.ResponseWriter, err error) {
	if err == nil {
		return
	}
	resp := classifySshErr(err)
	writeJSON(w, resp.HTTPStatus, resp)
}

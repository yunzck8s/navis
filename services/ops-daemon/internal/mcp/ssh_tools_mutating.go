package mcp

import (
	"context"
	"errors"
	"fmt"
	"path"
	"strings"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/policy"
	sshsftp "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/sftp"
	sshtypes "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/vault"
)

func (s *Server) registerSSHMutatingTools(srv *sdk.Server) {
	// 8. ssh_sftp_write_diff (Mutating; PROD -> Destructive; real Unified Diff preview)
	type sftpWriteDiffIn struct {
		HostID       string `json:"hostId" jsonschema:"Target SSH host ID"`
		Path         string `json:"path" jsonschema:"Absolute remote file path to write atomically"`
		Content      string `json:"content" jsonschema:"Complete proposed file content (UTF-8)"`
		PreserveMode *bool  `json:"preserveMode,omitempty" jsonschema:"Preserve existing file permission bits (default true)"`
		Summary      string `json:"summary,omitempty" jsonschema:"Short explanation of why this config change is needed"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "ssh_sftp_write_diff",
		Description: "Compute a real Unified Diff against the existing remote file, wait for human approval with DiffPreview, and write atomically via temp file + posix-rename.",
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in sftpWriteDiffIn) (*sdk.CallToolResult, sshsftp.WriteFileResult, error) {
		var out sshsftp.WriteFileResult
		if strings.TrimSpace(in.HostID) == "" || strings.TrimSpace(in.Path) == "" {
			return nil, out, errors.New("hostId and path are required")
		}
		if s.ssh == nil || s.ssh.SFTP == nil {
			return nil, out, errors.New("SSH SFTP service not configured")
		}

		// Read existing remote file BEFORE approval so human sees the real Unified Diff.
		// Skip remote read in read-only sessions so gate immediately blocks with 0 remote I/O.
		oldText := ""
		if !ReadOnlyFromContext(ctx) {
			if existing, rErr := s.ssh.SFTP.ReadFile(ctx, sshsftp.ReadFileRequest{
				HostID:   in.HostID,
				Path:     in.Path,
				MaxBytes: sshsftp.MaxInlineEditBytes,
				Encoding: "utf-8",
			}); rErr == nil {
				oldText = existing.Content
			} else if se, ok := sshtypes.AsError(rErr); !ok || se.Code != sshtypes.ErrCodeNotFound {
				// If it's not a benign "new file" case, surface read error (e.g., FILE_TOO_LARGE / PERMISSION_DENIED).
				if !strings.Contains(strings.ToLower(rErr.Error()), "not found") {
					return nil, out, rErr
				}
			}
		}

		diffPreview := ComputeUnifiedDiff(in.Path, oldText, in.Content)
		if IsSensitiveRemotePath(in.Path) {
			diffPreview = RedactSensitiveText(diffPreview)
		}

		hostTitle, isProd, metaErr := s.lookupSSHHostMeta(ctx, in.HostID)
		title := fmt.Sprintf("Write file %s on %s", in.Path, hostTitle)
		riskOverride := ""
		if isProd {
			title = fmt.Sprintf("[PROD] Write file %s on %s", in.Path, hostTitle)
			riskOverride = policy.RiskDestructive
		}
		summary := strings.TrimSpace(in.Summary)
		if summary == "" {
			summary = fmt.Sprintf("Atomically update %s (%d bytes) on %s", in.Path, len(in.Content), hostTitle)
		}

		// Avoid logging raw file content into approvals/audit input_json (DiffPreview carries the diff).
		auditInput := map[string]any{
			"hostId":       in.HostID,
			"path":         in.Path,
			"sizeBytes":    len(in.Content),
			"preserveMode": in.PreserveMode == nil || *in.PreserveMode,
		}
		meta := policy.ApprovalMeta{
			Title:         title,
			Summary:       summary,
			DiffPreview:   diffPreview,
			ClusterID:     in.HostID,
			TargetScope:   "ssh:" + strings.TrimSpace(in.HostID),
			IsProdTarget:  isProd,
			EnvUnverified: metaErr != nil,
			RiskOverride:  riskOverride,
		}

		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "ssh_sftp_write_diff", meta, auditInput, func(ctx context.Context) (string, error) {
			res, err := s.ssh.SFTP.WriteFile(ctx, sshsftp.WriteFileRequest{
				HostID:       in.HostID,
				Path:         in.Path,
				Content:      in.Content,
				Encoding:     "utf-8",
				PreserveMode: in.PreserveMode,
			})
			if err != nil {
				return "", err
			}
			out = res
			return fmt.Sprintf("atomically wrote %d bytes to %s", res.SizeBytes, res.Path), nil
		})
		return nil, out, err
	})

	// 9. ssh_systemd_reload_or_restart (Mutating; PROD -> Destructive)
	type systemdActionIn struct {
		HostID  string `json:"hostId" jsonschema:"Target SSH host ID"`
		Unit    string `json:"unit" jsonschema:"Systemd unit name (e.g. nginx.service)"`
		Action  string `json:"action" jsonschema:"Systemd action: reload, restart, start, or stop"`
		UseSudo bool   `json:"useSudo,omitempty" jsonschema:"Prefix command with non-interactive sudo -n"`
	}
	type systemdActionOut struct {
		OK      bool   `json:"ok"`
		HostID  string `json:"hostId"`
		Unit    string `json:"unit"`
		Action  string `json:"action"`
		Output  string `json:"output,omitempty"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "ssh_systemd_reload_or_restart",
		Description: "Reload, restart, start, or stop a validated systemd unit after human approval (PROD hosts disable allow_always).",
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in systemdActionIn) (*sdk.CallToolResult, systemdActionOut, error) {
		var out systemdActionOut
		if strings.TrimSpace(in.HostID) == "" {
			return nil, out, errors.New("hostId is required")
		}
		if err := ValidateSystemdUnit(in.Unit); err != nil {
			return nil, out, err
		}
		act := strings.ToLower(strings.TrimSpace(in.Action))
		switch act {
		case "reload", "restart", "start", "stop":
		default:
			return nil, out, fmt.Errorf("invalid systemd action %q (allowed: reload, restart, start, stop)", in.Action)
		}

		prefix := ""
		if in.UseSudo {
			prefix = "sudo -n "
		}
		cmd := fmt.Sprintf("%ssystemctl %s -- %s", prefix, act, shellSingleQuote(strings.TrimSpace(in.Unit)))
		hostTitle, isProd, metaErr := s.lookupSSHHostMeta(ctx, in.HostID)
		title := fmt.Sprintf("systemctl %s %s on %s", act, in.Unit, hostTitle)
		riskOverride := ""
		if isProd {
			title = fmt.Sprintf("[PROD] systemctl %s %s on %s", act, in.Unit, hostTitle)
			riskOverride = policy.RiskDestructive
		}

		meta := policy.ApprovalMeta{
			Title:         title,
			Summary:       fmt.Sprintf("Execute %s on %s", cmd, hostTitle),
			DiffPreview:   cmd,
			ClusterID:     in.HostID,
			TargetScope:   "ssh:" + strings.TrimSpace(in.HostID),
			IsProdTarget:  isProd,
			EnvUnverified: metaErr != nil,
			RiskOverride:  riskOverride,
		}
		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "ssh_systemd_reload_or_restart", meta, in, func(ctx context.Context) (string, error) {
			runner := s.sshRunner()
			if runner == nil {
				return "", errors.New("SSH exec runner not configured")
			}
			raw, err := runner.RunProbe(ctx, in.HostID, cmd, "")
			if err != nil {
				return "", err
			}
			out = systemdActionOut{
				OK:     true,
				HostID: in.HostID,
				Unit:   strings.TrimSpace(in.Unit),
				Action: act,
				Output: truncateMCPOutput(RedactSensitiveText(raw)),
			}
			return fmt.Sprintf("systemctl %s %s succeeded", act, in.Unit), nil
		})
		return nil, out, err
	})

	// 10. ssh_sftp_chmod_chown (Mutating; PROD or PROD+recursive -> Destructive)
	type chmodChownOut struct {
		OK     bool   `json:"ok"`
		HostID string `json:"hostId"`
		Path   string `json:"path"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "ssh_sftp_chmod_chown",
		Description: "Modify remote file/directory Unix permissions (chmod) or ownership (chown) after human approval (PROD escalates to Destructive).",
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in sshsftp.ChmodChownRequest) (*sdk.CallToolResult, chmodChownOut, error) {
		var out chmodChownOut
		if strings.TrimSpace(in.HostID) == "" || strings.TrimSpace(in.Path) == "" {
			return nil, out, errors.New("hostId and path are required")
		}
		if in.Mode == nil && strings.TrimSpace(in.Owner) == "" && strings.TrimSpace(in.Group) == "" {
			return nil, out, errors.New("at least one of mode, owner, or group is required")
		}

		hostTitle, isProd, metaErr := s.lookupSSHHostMeta(ctx, in.HostID)
		var previewParts []string
		recFlag := ""
		if in.Recursive {
			recFlag = "-R "
		}
		if in.Mode != nil {
			previewParts = append(previewParts, fmt.Sprintf("chmod %s%04o %s", recFlag, *in.Mode, in.Path))
		}
		if in.Owner != "" || in.Group != "" {
			previewParts = append(previewParts, fmt.Sprintf("chown %s%s:%s %s", recFlag, in.Owner, in.Group, in.Path))
		}
		cmdPreview := strings.Join(previewParts, " && ")
		title := fmt.Sprintf("Update permissions on %s (%s)", in.Path, hostTitle)
		riskOverride := ""
		if isProd {
			title = fmt.Sprintf("[PROD] Update permissions on %s (%s)", in.Path, hostTitle)
			riskOverride = policy.RiskDestructive
		}

		meta := policy.ApprovalMeta{
			Title:         title,
			Summary:       fmt.Sprintf("Apply %s on %s", cmdPreview, hostTitle),
			DiffPreview:   cmdPreview,
			ClusterID:     in.HostID,
			TargetScope:   "ssh:" + strings.TrimSpace(in.HostID),
			IsProdTarget:  isProd,
			EnvUnverified: metaErr != nil,
			RiskOverride:  riskOverride,
		}
		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "ssh_sftp_chmod_chown", meta, in, func(ctx context.Context) (string, error) {
			if s.ssh == nil || s.ssh.SFTP == nil {
				return "", errors.New("SSH SFTP service not configured")
			}
			if err := s.ssh.SFTP.ChmodChown(ctx, in); err != nil {
				return "", err
			}
			out = chmodChownOut{OK: true, HostID: in.HostID, Path: in.Path}
			return fmt.Sprintf("updated permissions on %s", in.Path), nil
		})
		return nil, out, err
	})
}

func (s *Server) registerSSHDestructiveTools(srv *sdk.Server) {
	// 11. ssh_exec_command (Destructive — allow_always strictly blocked)
	type execCmdIn struct {
		HostID  string `json:"hostId" jsonschema:"Target SSH host ID"`
		Command string `json:"command" jsonschema:"Shell command to execute on the remote host"`
	}
	type execCmdOut struct {
		HostID  string `json:"hostId"`
		Command string `json:"command"`
		Output  string `json:"output"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "ssh_exec_command",
		Description: "Execute an arbitrary shell command on a remote SSH host. Always requires explicit per-invocation human approval (allow_always disabled).",
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in execCmdIn) (*sdk.CallToolResult, execCmdOut, error) {
		var out execCmdOut
		if strings.TrimSpace(in.HostID) == "" || strings.TrimSpace(in.Command) == "" {
			return nil, out, errors.New("hostId and command are required")
		}
		hostTitle, isProd, metaErr := s.lookupSSHHostMeta(ctx, in.HostID)
		title := fmt.Sprintf("Execute command on %s", hostTitle)
		if isProd {
			title = fmt.Sprintf("[PROD] Execute command on %s", hostTitle)
		}
		meta := policy.ApprovalMeta{
			Title:         title,
			Summary:       fmt.Sprintf("Run command on %s: %s", hostTitle, in.Command),
			DiffPreview:   in.Command,
			ClusterID:     in.HostID,
			TargetScope:   "ssh:" + strings.TrimSpace(in.HostID),
			IsProdTarget:  isProd,
			EnvUnverified: metaErr != nil,
		}
		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "ssh_exec_command", meta, in, func(ctx context.Context) (string, error) {
			runner := s.sshRunner()
			if runner == nil {
				return "", errors.New("SSH exec runner not configured")
			}
			raw, err := runner.RunProbe(ctx, in.HostID, in.Command, "")
			if err != nil {
				return "", err
			}
			out = execCmdOut{
				HostID:  in.HostID,
				Command: in.Command,
				Output:  truncateMCPOutput(RedactSensitiveText(raw)),
			}
			return fmt.Sprintf("command completed (%d bytes output)", len(out.Output)), nil
		})
		return nil, out, err
	})

	// 12. ssh_sudo_exec (Destructive — never caches sudo credentials across calls)
	type sudoExecIn struct {
		HostID       string `json:"hostId" jsonschema:"Target SSH host ID"`
		Command      string `json:"command" jsonschema:"Command to run with sudo privileges"`
		SudoPassword string `json:"sudoPassword,omitempty" jsonschema:"Optional single-use sudo password (never cached or logged)"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "ssh_sudo_exec",
		Description: "Execute a single privileged command via sudo after mandatory human approval. Sudo credentials are never cached or persisted.",
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in sudoExecIn) (*sdk.CallToolResult, execCmdOut, error) {
		var out execCmdOut
		pwdBytes := []byte(in.SudoPassword)
		defer vault.Zeroize(pwdBytes)

		if strings.TrimSpace(in.HostID) == "" || strings.TrimSpace(in.Command) == "" {
			return nil, out, errors.New("hostId and command are required")
		}
		hostTitle, isProd, metaErr := s.lookupSSHHostMeta(ctx, in.HostID)
		title := fmt.Sprintf("Execute SUDO command on %s", hostTitle)
		if isProd {
			title = fmt.Sprintf("[PROD] Execute SUDO command on %s", hostTitle)
		}
		// Never persist sudoPassword into approval or audit JSON.
		sanitizedInput := map[string]any{
			"hostId":  in.HostID,
			"command": in.Command,
		}
		meta := policy.ApprovalMeta{
			Title:         title,
			Summary:       fmt.Sprintf("Run privileged sudo command on %s (single-use, uncached)", hostTitle),
			DiffPreview:   "sudo -- /bin/sh -c " + shellSingleQuote(in.Command),
			ClusterID:     in.HostID,
			TargetScope:   "ssh:" + strings.TrimSpace(in.HostID),
			IsProdTarget:  isProd,
			EnvUnverified: metaErr != nil,
		}
		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "ssh_sudo_exec", meta, sanitizedInput, func(ctx context.Context) (string, error) {
			runner := s.sshRunner()
			if runner == nil {
				return "", errors.New("SSH exec runner not configured")
			}
			var (
				cmd   string
				stdin string
			)
			if len(pwdBytes) > 0 {
				// Use -k to invalidate cached sudo timestamp so privilege is never persisted across calls.
				cmd = "sudo -k -S -p '' -- /bin/sh -c " + shellSingleQuote(in.Command)
				stdin = string(pwdBytes) + "\n"
			} else {
				cmd = "sudo -k -n -- /bin/sh -c " + shellSingleQuote(in.Command)
			}
			raw, err := runner.RunProbe(ctx, in.HostID, cmd, stdin)
			if err != nil {
				return "", err
			}
			out = execCmdOut{
				HostID:  in.HostID,
				Command: in.Command,
				Output:  truncateMCPOutput(RedactSensitiveText(raw)),
			}
			return fmt.Sprintf("sudo command completed (%d bytes output)", len(out.Output)), nil
		})
		return nil, out, err
	})

	// 13. ssh_sftp_delete (Destructive — refuses "/" or empty BEFORE approval)
	type sftpDeleteIn struct {
		HostID    string   `json:"hostId" jsonschema:"Target SSH host ID"`
		Paths     []string `json:"paths" jsonschema:"One or more remote paths to delete (refuses '/' or empty)"`
		Recursive bool     `json:"recursive,omitempty" jsonschema:"Recursively delete directories"`
	}
	type sftpDeleteOut struct {
		OK           bool `json:"ok"`
		DeletedCount int  `json:"deletedCount"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "ssh_sftp_delete",
		Description: "Delete remote files or directories via SFTP after mandatory human approval. Unconditionally rejects '/' or empty paths.",
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in sftpDeleteIn) (*sdk.CallToolResult, sftpDeleteOut, error) {
		var out sftpDeleteOut
		if strings.TrimSpace(in.HostID) == "" || len(in.Paths) == 0 {
			return nil, out, errors.New("hostId and at least one path are required")
		}
		for _, p := range in.Paths {
			trimmed := strings.TrimSpace(p)
			cleaned := path.Clean(trimmed)
			if trimmed == "" || strings.ContainsRune(trimmed, 0) || cleaned == "/" || cleaned == "." || cleaned == ".." {
				return nil, out, fmt.Errorf("refusing to delete protected or empty path %q", p)
			}
		}

		hostTitle, isProd, metaErr := s.lookupSSHHostMeta(ctx, in.HostID)
		title := fmt.Sprintf("Delete %d remote path(s) on %s", len(in.Paths), hostTitle)
		if isProd {
			title = fmt.Sprintf("[PROD] Delete %d remote path(s) on %s", len(in.Paths), hostTitle)
		}
		meta := policy.ApprovalMeta{
			Title:         title,
			Summary:       fmt.Sprintf("Delete %s (recursive=%v) on %s", strings.Join(in.Paths, ", "), in.Recursive, hostTitle),
			DiffPreview:   strings.Join(in.Paths, "\n"),
			ClusterID:     in.HostID,
			TargetScope:   "ssh:" + strings.TrimSpace(in.HostID),
			IsProdTarget:  isProd,
			EnvUnverified: metaErr != nil,
		}
		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "ssh_sftp_delete", meta, in, func(ctx context.Context) (string, error) {
			if s.ssh == nil || s.ssh.SFTP == nil {
				return "", errors.New("SSH SFTP service not configured")
			}
			if err := s.ssh.SFTP.Delete(ctx, in.HostID, in.Paths, in.Recursive); err != nil {
				return "", err
			}
			out = sftpDeleteOut{OK: true, DeletedCount: len(in.Paths)}
			return fmt.Sprintf("deleted %d path(s)", len(in.Paths)), nil
		})
		return nil, out, err
	})

	// 14. ssh_signal_process (Destructive — refuses pid <= 1, only TERM/KILL)
	type signalProcIn struct {
		HostID  string `json:"hostId" jsonschema:"Target SSH host ID"`
		PID     int    `json:"pid" jsonschema:"Target process ID (must be > 1)"`
		Signal  string `json:"signal" jsonschema:"Signal to send: TERM/SIGTERM or KILL/SIGKILL"`
		UseSudo bool   `json:"useSudo,omitempty" jsonschema:"Send signal via non-interactive sudo -n"`
	}
	type signalProcOut struct {
		OK     bool   `json:"ok"`
		HostID string `json:"hostId"`
		PID    int    `json:"pid"`
		Signal string `json:"signal"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "ssh_signal_process",
		Description: "Send TERM or KILL to a remote process (PID > 1) after mandatory human approval. Unconditionally rejects PID <= 1.",
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in signalProcIn) (*sdk.CallToolResult, signalProcOut, error) {
		var out signalProcOut
		if strings.TrimSpace(in.HostID) == "" {
			return nil, out, errors.New("hostId is required")
		}
		if in.PID <= 1 {
			return nil, out, fmt.Errorf("refusing to signal protected PID %d (must be > 1)", in.PID)
		}
		upperSig := strings.ToUpper(strings.TrimSpace(in.Signal))
		if upperSig != "TERM" && upperSig != "SIGTERM" && upperSig != "KILL" && upperSig != "SIGKILL" {
			return nil, out, fmt.Errorf("unsupported signal %q (only TERM/SIGTERM and KILL/SIGKILL allowed)", in.Signal)
		}

		hostTitle, isProd, metaErr := s.lookupSSHHostMeta(ctx, in.HostID)
		title := fmt.Sprintf("Signal PID %d (%s) on %s", in.PID, upperSig, hostTitle)
		if isProd {
			title = fmt.Sprintf("[PROD] Signal PID %d (%s) on %s", in.PID, upperSig, hostTitle)
		}
		meta := policy.ApprovalMeta{
			Title:         title,
			Summary:       fmt.Sprintf("Send %s to PID %d on %s (sudo=%v)", upperSig, in.PID, hostTitle, in.UseSudo),
			DiffPreview:   fmt.Sprintf("kill -s %s -- %d", upperSig, in.PID),
			ClusterID:     in.HostID,
			TargetScope:   "ssh:" + strings.TrimSpace(in.HostID),
			IsProdTarget:  isProd,
			EnvUnverified: metaErr != nil,
		}
		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "ssh_signal_process", meta, in, func(ctx context.Context) (string, error) {
			if s.ssh == nil || s.ssh.Processes == nil {
				return "", errors.New("SSH process manager not configured")
			}
			if err := s.ssh.Processes.SignalProcess(ctx, in.HostID, in.PID, in.Signal, in.UseSudo); err != nil {
				return "", err
			}
			out = signalProcOut{OK: true, HostID: in.HostID, PID: in.PID, Signal: upperSig}
			return fmt.Sprintf("signaled PID %d with %s", in.PID, upperSig), nil
		})
		return nil, out, err
	})
}

package mcp

import (
	"context"
	"errors"
	"fmt"
	"strings"

	sdk "github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/policy"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/dialer"
	sshmonitor "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/monitor"
	sshsftp "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/sftp"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

const (
	maxMCPReadTextBytes = 256 * 1024 // 256 KiB cap for ssh_sftp_read_text (§5.2)
	maxMCPOutputChars   = 64 * 1024
)

// SSHServices bundles the pure-Go SSH engine dependencies exposed through
// Navis' built-in /mcp endpoint under policy.ApprovalGate (§5.2).
type SSHServices struct {
	Store     *store.Store
	Dialer    *dialer.HostConnectionManager
	SFTP      *sshsftp.Service
	Monitor   *sshmonitor.Scheduler
	Processes *sshmonitor.ProcessManager
	Runner    sshmonitor.ProbeRunner
}

func (s *Server) registerSSHTools(srv *sdk.Server) {
	readOnlyTools := []string{
		"ssh_list_hosts",
		"ssh_get_host_metrics",
		"ssh_systemd_status",
		"ssh_journal_query",
		"ssh_sftp_list",
		"ssh_sftp_read_text",
		"ssh_exec_readonly",
	}
	for _, name := range readOnlyTools {
		s.gate.RegisterTool(name, policy.RiskReadOnly)
	}

	mutatingTools := []string{
		"ssh_sftp_write_diff",
		"ssh_systemd_reload_or_restart",
		"ssh_sftp_chmod_chown",
	}
	for _, name := range mutatingTools {
		s.gate.RegisterTool(name, policy.RiskMutating)
	}

	destructiveTools := []string{
		"ssh_exec_command",
		"ssh_sudo_exec",
		"ssh_sftp_delete",
		"ssh_signal_process",
	}
	for _, name := range destructiveTools {
		s.gate.RegisterTool(name, policy.RiskDestructive)
	}

	s.registerSSHReadOnlyTools(srv)
	s.registerSSHMutatingTools(srv)
	s.registerSSHDestructiveTools(srv)
}

func (s *Server) sshRunner() sshmonitor.ProbeRunner {
	if s.ssh == nil {
		return nil
	}
	if s.ssh.Runner != nil {
		return s.ssh.Runner
	}
	if s.ssh.Dialer != nil {
		return sshmonitor.NewSSHProbeRunner(s.ssh.Dialer)
	}
	return nil
}

func (s *Server) classifySSHHostProd(ctx context.Context, hostID string) (bool, error) {
	_, isProd, err := s.lookupSSHHostMeta(ctx, hostID)
	return isProd, err
}

func (s *Server) lookupSSHHostMeta(ctx context.Context, hostID string) (title string, isProd bool, lookupErr error) {
	hid := strings.TrimSpace(hostID)
	title = hid
	st := s.store
	if s.ssh != nil && s.ssh.Store != nil {
		st = s.ssh.Store
	}
	if hid == "" {
		return title, false, errors.New("mcp: ssh hostId is empty")
	}
	if st == nil {
		return title, false, errors.New("mcp: ssh metadata store unavailable")
	}
	rec, err := st.GetSSHHost(ctx, hid)
	if err != nil {
		return title, false, fmt.Errorf("mcp: ssh host metadata lookup failed: %w", err)
	}
	if strings.TrimSpace(rec.Title) != "" {
		title = rec.Title
	}
	return title, IsProdSSHHost(rec.EnvTag, rec.Title, rec.Host), nil
}

func (s *Server) registerSSHReadOnlyTools(srv *sdk.Server) {
	// 1. ssh_list_hosts (ReadOnly, zero secrets)
	type listHostsIn struct {
		EnvTag string `json:"envTag,omitempty" jsonschema:"Optional environment tag filter (prod, staging, dev, test)"`
	}
	type mcpHostItem struct {
		ID       string `json:"id"`
		Title    string `json:"title"`
		Host     string `json:"host"`
		Port     int    `json:"port"`
		Username string `json:"username,omitempty"`
		GroupID  string `json:"groupId,omitempty"`
		EnvTag   string `json:"envTag,omitempty"`
		Source   string `json:"source"`
		Status   string `json:"status"`
		Note     string `json:"note,omitempty"`
	}
	type listHostsOut struct {
		Hosts []mcpHostItem `json:"hosts"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "ssh_list_hosts",
		Description: "List configured SSH hosts, environment tags (prod/dev), and connection status without exposing any credentials.",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in listHostsIn) (*sdk.CallToolResult, listHostsOut, error) {
		var out listHostsOut
		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "ssh_list_hosts", policy.ApprovalMeta{
			Title:   "List SSH hosts",
			Summary: "List configured SSH hosts (zero credentials)",
		}, in, func(ctx context.Context) (string, error) {
			st := s.store
			if s.ssh != nil && s.ssh.Store != nil {
				st = s.ssh.Store
			}
			if st == nil {
				return "", errors.New("SSH store not configured")
			}
			recs, err := st.ListSSHHosts(ctx)
			if err != nil {
				return "", err
			}
			filterEnv := strings.ToLower(strings.TrimSpace(in.EnvTag))
			out.Hosts = make([]mcpHostItem, 0, len(recs))
			for _, r := range recs {
				if filterEnv != "" && strings.ToLower(strings.TrimSpace(r.EnvTag)) != filterEnv {
					continue
				}
				status := "disconnected"
				if s.ssh != nil && s.ssh.Dialer != nil {
					if rt := s.ssh.Dialer.GetHostState(r.ID); rt.Status != "" {
						status = string(rt.Status)
					}
				}
				out.Hosts = append(out.Hosts, mcpHostItem{
					ID:       r.ID,
					Title:    r.Title,
					Host:     r.Host,
					Port:     r.Port,
					Username: r.Username,
					GroupID:  r.GroupID,
					EnvTag:   r.EnvTag,
					Source:   r.Source,
					Status:   status,
					Note:     r.Note,
				})
			}
			return fmt.Sprintf("listed %d SSH hosts", len(out.Hosts)), nil
		})
		return nil, out, err
	})

	// 2. ssh_get_host_metrics (ReadOnly, runs agentless XTMON/1 probe)
	type getMetricsIn struct {
		HostID   string   `json:"hostId" jsonschema:"Target SSH host ID"`
		Sections []string `json:"sections,omitempty" jsonschema:"Optional metric cards (system, cpu, memory, network, disk, gpu, processes)"`
	}
	type getMetricsOut struct {
		Snapshot sshmonitor.Snapshot `json:"snapshot"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "ssh_get_host_metrics",
		Description: "Collect real-time OS, LoadAvg, CPU, Memory/Swap, Network, Disk, GPU, and Top process metrics via the read-only agentless XTMON/1 probe.",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in getMetricsIn) (*sdk.CallToolResult, getMetricsOut, error) {
		var out getMetricsOut
		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "ssh_get_host_metrics", policy.ApprovalMeta{
			Title:     fmt.Sprintf("Collect metrics on %s", in.HostID),
			Summary:   fmt.Sprintf("Run agentless XTMON/1 probe on host %s", in.HostID),
			ClusterID: in.HostID,
		}, in, func(ctx context.Context) (string, error) {
			if strings.TrimSpace(in.HostID) == "" {
				return "", errors.New("hostId is required")
			}
			if s.ssh == nil || s.ssh.Monitor == nil {
				return "", errors.New("SSH monitor scheduler not configured")
			}
			snap, err := s.ssh.Monitor.CollectOnce(ctx, in.HostID, in.Sections)
			if err != nil {
				return "", err
			}
			out.Snapshot = snap
			return fmt.Sprintf("collected XTMON/1 snapshot for %s in %dms", in.HostID, snap.SampleDurationMs), nil
		})
		return nil, out, err
	})

	// 3. ssh_systemd_status (ReadOnly, strict unit regex)
	type systemdStatusIn struct {
		HostID string `json:"hostId" jsonschema:"Target SSH host ID"`
		Unit   string `json:"unit,omitempty" jsonschema:"Systemd unit name (required for status/cat; optional for failed)"`
		Mode   string `json:"mode,omitempty" jsonschema:"Query mode: status (default), cat, or failed"`
	}
	type systemdStatusOut struct {
		HostID string `json:"hostId"`
		Unit   string `json:"unit,omitempty"`
		Mode   string `json:"mode"`
		Output string `json:"output"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "ssh_systemd_status",
		Description: "Inspect systemd unit status, unit file definition (cat), or failed units via read-only parameterized systemctl.",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in systemdStatusIn) (*sdk.CallToolResult, systemdStatusOut, error) {
		var out systemdStatusOut
		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "ssh_systemd_status", policy.ApprovalMeta{
			Title:     fmt.Sprintf("Inspect systemd (%s) on %s", in.Unit, in.HostID),
			Summary:   fmt.Sprintf("Read-only systemctl %s %s on %s", in.Mode, in.Unit, in.HostID),
			ClusterID: in.HostID,
		}, in, func(ctx context.Context) (string, error) {
			if strings.TrimSpace(in.HostID) == "" {
				return "", errors.New("hostId is required")
			}
			runner := s.sshRunner()
			if runner == nil {
				return "", errors.New("SSH exec runner not configured")
			}
			mode := strings.ToLower(strings.TrimSpace(in.Mode))
			if mode == "" {
				mode = "status"
			}
			var cmd string
			switch mode {
			case "failed":
				cmd = "systemctl --no-pager --failed"
			case "status":
				if err := ValidateSystemdUnit(in.Unit); err != nil {
					return "", err
				}
				cmd = fmt.Sprintf("systemctl --no-pager --full status -- %s", shellSingleQuote(strings.TrimSpace(in.Unit)))
			case "cat":
				if err := ValidateSystemdUnit(in.Unit); err != nil {
					return "", err
				}
				cmd = fmt.Sprintf("systemctl --no-pager cat -- %s", shellSingleQuote(strings.TrimSpace(in.Unit)))
			default:
				return "", fmt.Errorf("unsupported mode %q (expected status, cat, or failed)", in.Mode)
			}
			raw, runErr := runner.RunProbe(ctx, in.HostID, cmd, "")
			// systemctl status returns exit code 3 for inactive units while still outputting valid diagnostics.
			if runErr != nil && strings.TrimSpace(raw) == "" {
				return "", runErr
			}
			out = systemdStatusOut{
				HostID: in.HostID,
				Unit:   strings.TrimSpace(in.Unit),
				Mode:   mode,
				Output: truncateMCPOutput(RedactSensitiveText(raw)),
			}
			return fmt.Sprintf("systemctl %s returned %d bytes", mode, len(out.Output)), nil
		})
		return nil, out, err
	})

	// 4. ssh_journal_query (ReadOnly, strictly parameterized journalctl, secret-redacted)
	type journalQueryIn struct {
		HostID   string `json:"hostId" jsonschema:"Target SSH host ID"`
		Unit     string `json:"unit,omitempty" jsonschema:"Optional systemd unit name"`
		Lines    int    `json:"lines,omitempty" jsonschema:"Number of log lines to fetch (default 100, max 1000)"`
		Since    string `json:"since,omitempty" jsonschema:"Optional journalctl --since expression (e.g. '1 hour ago', '2026-12-15 00:00:00')"`
		Priority string `json:"priority,omitempty" jsonschema:"Optional max syslog priority (emerg..debug or 0..7)"`
	}
	type journalQueryOut struct {
		HostID string `json:"hostId"`
		Lines  int    `json:"lines"`
		Output string `json:"output"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "ssh_journal_query",
		Description: "Query systemd journal logs with bounded lines, optional unit/time/priority filters, and automatic secret redaction.",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in journalQueryIn) (*sdk.CallToolResult, journalQueryOut, error) {
		var out journalQueryOut
		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "ssh_journal_query", policy.ApprovalMeta{
			Title:     fmt.Sprintf("Query journalctl on %s", in.HostID),
			Summary:   fmt.Sprintf("Read-only journalctl query on host %s (unit=%s)", in.HostID, in.Unit),
			ClusterID: in.HostID,
		}, in, func(ctx context.Context) (string, error) {
			if strings.TrimSpace(in.HostID) == "" {
				return "", errors.New("hostId is required")
			}
			runner := s.sshRunner()
			if runner == nil {
				return "", errors.New("SSH exec runner not configured")
			}
			lines := in.Lines
			if lines <= 0 {
				lines = 100
			}
			if lines > 1000 {
				lines = 1000
			}
			args := []string{"journalctl", "--no-pager", fmt.Sprintf("-n %d", lines)}
			if strings.TrimSpace(in.Unit) != "" {
				if err := ValidateSystemdUnit(in.Unit); err != nil {
					return "", err
				}
				args = append(args, "-u", shellSingleQuote(strings.TrimSpace(in.Unit)))
			}
			if since := strings.TrimSpace(in.Since); since != "" {
				if strings.HasPrefix(since, "-") || !validSinceRe.MatchString(since) {
					return "", fmt.Errorf("invalid since expression %q", since)
				}
				args = append(args, "--since", shellSingleQuote(since))
			}
			if prio := strings.ToLower(strings.TrimSpace(in.Priority)); prio != "" {
				validPrio := map[string]bool{
					"0": true, "1": true, "2": true, "3": true, "4": true, "5": true, "6": true, "7": true,
					"emerg": true, "alert": true, "crit": true, "err": true, "warning": true, "notice": true, "info": true, "debug": true,
				}
				if !validPrio[prio] {
					return "", fmt.Errorf("invalid journalctl priority %q", in.Priority)
				}
				args = append(args, "-p", shellSingleQuote(prio))
			}
			raw, err := runner.RunProbe(ctx, in.HostID, strings.Join(args, " "), "")
			if err != nil {
				return "", err
			}
			out = journalQueryOut{
				HostID: in.HostID,
				Lines:  lines,
				Output: truncateMCPOutput(RedactSensitiveText(raw)),
			}
			return fmt.Sprintf("journalctl returned %d bytes", len(out.Output)), nil
		})
		return nil, out, err
	})

	// 5. ssh_sftp_list (ReadOnly)
	type sftpListIn struct {
		HostID     string `json:"hostId" jsonschema:"Target SSH host ID"`
		Path       string `json:"path,omitempty" jsonschema:"Remote directory path (default '.')"`
		ShowHidden bool   `json:"showHidden,omitempty" jsonschema:"Include dotfiles"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "ssh_sftp_list",
		Description: "List files and directories at a remote path over SFTP.",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in sftpListIn) (*sdk.CallToolResult, sshsftp.ListResult, error) {
		var out sshsftp.ListResult
		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "ssh_sftp_list", policy.ApprovalMeta{
			Title:     fmt.Sprintf("List SFTP directory %s", in.Path),
			Summary:   fmt.Sprintf("List %s on host %s", in.Path, in.HostID),
			ClusterID: in.HostID,
		}, in, func(ctx context.Context) (string, error) {
			if strings.TrimSpace(in.HostID) == "" {
				return "", errors.New("hostId is required")
			}
			if s.ssh == nil || s.ssh.SFTP == nil {
				return "", errors.New("SSH SFTP service not configured")
			}
			res, err := s.ssh.SFTP.List(ctx, in.HostID, in.Path, in.ShowHidden)
			if err != nil {
				return "", err
			}
			out = res
			return fmt.Sprintf("listed %d entries in %s", len(res.Entries), res.RealPath), nil
		})
		return nil, out, err
	})

	// 6. ssh_sftp_read_text (ReadOnly <=256KB; sensitive paths escalate to RiskMutating!)
	type sftpReadTextIn struct {
		HostID   string `json:"hostId" jsonschema:"Target SSH host ID"`
		Path     string `json:"path" jsonschema:"Remote file path to read (max 256 KiB)"`
		MaxBytes int64  `json:"maxBytes,omitempty" jsonschema:"Optional cap in bytes (default and max 262144)"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "ssh_sftp_read_text",
		Description: "Read a remote text/config/log file (<=256 KiB). Reading sensitive credential paths (/etc/shadow, *.pem, *.key, id_rsa, .env) automatically escalates to HITL approval.",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in sftpReadTextIn) (*sdk.CallToolResult, sshsftp.ReadFileResult, error) {
		var out sshsftp.ReadFileResult
		if strings.TrimSpace(in.HostID) == "" || strings.TrimSpace(in.Path) == "" {
			return nil, out, errors.New("hostId and path are required")
		}
		hostTitle, isProd, metaErr := s.lookupSSHHostMeta(ctx, in.HostID)
		meta := policy.ApprovalMeta{
			Title:         fmt.Sprintf("Read remote file %s on %s", in.Path, hostTitle),
			Summary:       fmt.Sprintf("Read %s on host %s", in.Path, hostTitle),
			ClusterID:     in.HostID,
			TargetScope:   "ssh:" + strings.TrimSpace(in.HostID),
			IsProdTarget:  isProd,
			EnvUnverified: metaErr != nil,
		}
		if IsSensitiveRemotePath(in.Path) {
			meta.Title = fmt.Sprintf("Read SENSITIVE file %s on %s", in.Path, hostTitle)
			meta.Summary = fmt.Sprintf("Sensitive credential/key path detected (%s) — requires explicit human approval", in.Path)
			meta.RiskOverride = policy.RiskMutating
			if isProd {
				meta.RiskOverride = policy.RiskDestructive
			}
		}
		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "ssh_sftp_read_text", meta, in, func(ctx context.Context) (string, error) {
			if s.ssh == nil || s.ssh.SFTP == nil {
				return "", errors.New("SSH SFTP service not configured")
			}
			maxB := in.MaxBytes
			if maxB <= 0 || maxB > maxMCPReadTextBytes {
				maxB = maxMCPReadTextBytes
			}
			res, err := s.ssh.SFTP.ReadFile(ctx, sshsftp.ReadFileRequest{
				HostID:   in.HostID,
				Path:     in.Path,
				MaxBytes: maxB,
				Encoding: "utf-8",
			})
			if err != nil {
				return "", err
			}
			out = res
			return fmt.Sprintf("read %d bytes from %s", res.SizeBytes, res.Path), nil
		})
		return nil, out, err
	})

	// 7. ssh_exec_readonly (ReadOnly when validator passes; escalates to RiskMutating otherwise!)
	type execReadonlyIn struct {
		HostID  string `json:"hostId" jsonschema:"Target SSH host ID"`
		Command string `json:"command" jsonschema:"Read-only diagnostic command (e.g. 'df -h', 'free -m', 'ss -tulpn', 'nginx -t')"`
	}
	type execCommandOut struct {
		HostID  string `json:"hostId"`
		Command string `json:"command"`
		Output  string `json:"output"`
	}
	sdk.AddTool(srv, &sdk.Tool{
		Name:        "ssh_exec_readonly",
		Description: "Run a validated read-only diagnostic command on a remote SSH host. Commands with redirections, command substitution, or non-read-only binaries automatically escalate to HITL approval.",
		Annotations: &sdk.ToolAnnotations{ReadOnlyHint: true},
	}, func(ctx context.Context, _ *sdk.CallToolRequest, in execReadonlyIn) (*sdk.CallToolResult, execCommandOut, error) {
		var out execCommandOut
		if strings.TrimSpace(in.HostID) == "" || strings.TrimSpace(in.Command) == "" {
			return nil, out, errors.New("hostId and command are required")
		}
		hostTitle, isProd, metaErr := s.lookupSSHHostMeta(ctx, in.HostID)
		meta := policy.ApprovalMeta{
			Title:         fmt.Sprintf("Read-only command on %s", hostTitle),
			Summary:       fmt.Sprintf("Execute %q on %s", in.Command, hostTitle),
			DiffPreview:   in.Command,
			ClusterID:     in.HostID,
			TargetScope:   "ssh:" + strings.TrimSpace(in.HostID),
			IsProdTarget:  isProd,
			EnvUnverified: metaErr != nil,
		}
		if ok, reason := ValidateReadonlyShellCommand(in.Command); !ok {
			meta.Title = fmt.Sprintf("Escalated command on %s (%s)", hostTitle, reason)
			meta.Summary = fmt.Sprintf("Command failed read-only check (%s): %s", reason, in.Command)
			meta.RiskOverride = policy.RiskMutating
			if isProd {
				meta.RiskOverride = policy.RiskDestructive
			}
		}
		_, err := s.gate.ExecuteWithMeta(ctx, SessionIDFromContext(ctx), "ssh_exec_readonly", meta, in, func(ctx context.Context) (string, error) {
			runner := s.sshRunner()
			if runner == nil {
				return "", errors.New("SSH exec runner not configured")
			}
			raw, err := runner.RunProbe(ctx, in.HostID, in.Command, "")
			if err != nil {
				return "", err
			}
			out = execCommandOut{
				HostID:  in.HostID,
				Command: in.Command,
				Output:  truncateMCPOutput(RedactSensitiveText(raw)),
			}
			return fmt.Sprintf("command returned %d bytes", len(out.Output)), nil
		})
		return nil, out, err
	})
}

func truncateMCPOutput(s string) string {
	if len(s) <= maxMCPOutputChars {
		return s
	}
	return s[:maxMCPOutputChars] + "\n...(output truncated)"
}

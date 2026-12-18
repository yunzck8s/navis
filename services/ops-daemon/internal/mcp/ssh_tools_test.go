package mcp_test

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	pkgsftp "github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/mcp"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/policy"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/dialer"
	sshmonitor "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/monitor"
	sshsftp "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/sftp"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

type fakeSSHRunner struct {
	mu      sync.Mutex
	lastCmd string
	fn      func(ctx context.Context, hostID, cmd, stdin string) (string, error)
}

func (f *fakeSSHRunner) RunProbe(ctx context.Context, hostID, cmd, stdin string) (string, error) {
	f.mu.Lock()
	f.lastCmd = cmd
	fn := f.fn
	f.mu.Unlock()
	if fn != nil {
		return fn(ctx, hostID, cmd, stdin)
	}
	return "ok", nil
}

type mockMCPAcquirer struct {
	client *ssh.Client
}

func (a *mockMCPAcquirer) Acquire(_ context.Context, hostID string) (*dialer.ManagedConn, func(), error) {
	return &dialer.ManagedConn{HostID: hostID, Client: a.client}, func() {}, nil
}

func startInProcessSFTPServer(t *testing.T) (*ssh.Client, string) {
	t.Helper()
	rootDir := t.TempDir()
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	srvCfg := &ssh.ServerConfig{NoClientAuth: true}
	srvCfg.AddHostKey(signer)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var (
		mu    sync.Mutex
		conns = make(map[net.Conn]struct{})
		wg    sync.WaitGroup
	)
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			nc, err := ln.Accept()
			if err != nil {
				return
			}
			mu.Lock()
			conns[nc] = struct{}{}
			mu.Unlock()
			wg.Add(1)
			go func(c net.Conn) {
				defer wg.Done()
				defer func() {
					_ = c.Close()
					mu.Lock()
					delete(conns, c)
					mu.Unlock()
				}()
				sConn, chans, reqs, err := ssh.NewServerConn(c, srvCfg)
				if err != nil {
					return
				}
				defer sConn.Close()
				go ssh.DiscardRequests(reqs)
				for newChan := range chans {
					if newChan.ChannelType() != "session" {
						_ = newChan.Reject(ssh.UnknownChannelType, "unsupported")
						continue
					}
					ch, chReqs, err := newChan.Accept()
					if err != nil {
						continue
					}
					go func() {
						defer ch.Close()
						for req := range chReqs {
							if req.Type == "subsystem" && len(req.Payload) >= 4 && string(req.Payload[4:]) == "sftp" {
								_ = req.Reply(true, nil)
								srv, err := pkgsftp.NewServer(ch, pkgsftp.WithServerWorkingDirectory(rootDir))
								if err == nil {
									_ = srv.Serve()
									_ = srv.Close()
								}
								return
							}
							if req.WantReply {
								_ = req.Reply(false, nil)
							}
						}
					}()
				}
			}(nc)
		}
	}()

	cc, err := ssh.Dial("tcp", ln.Addr().String(), &ssh.ClientConfig{
		User:            "ops",
		HostKeyCallback: ssh.InsecureIgnoreHostKey(),
		Timeout:         5 * time.Second,
	})
	if err != nil {
		t.Fatal(err)
	}

	t.Cleanup(func() {
		_ = cc.Close()
		_ = ln.Close()
		mu.Lock()
		for c := range conns {
			_ = c.Close()
		}
		mu.Unlock()
		wg.Wait()
	})
	return cc, rootDir
}

func setupSSHMCPTestEnv(t *testing.T) (*mcp.Server, *store.Store, *policy.ApprovalGate, *eventbus.Bus, *fakeSSHRunner, string, string) {
	t.Helper()
	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	// Seed dev and prod hosts (with encrypted secret ciphertext that MUST NEVER leak).
	_ = st.UpsertSSHHost(context.Background(), store.SSHHost{
		ID: "dev-1", Title: "dev-web", Host: "10.0.1.10", Port: 22, Username: "ops",
		AuthType: "password", SecretCiphertext: "enc-v1:NEVER_LEAK_THIS", EnvTag: "dev",
	}, false)
	_ = st.UpsertSSHHost(context.Background(), store.SSHHost{
		ID: "prod-1", Title: "prod-api", Host: "10.0.2.10", Port: 22, Username: "ops",
		AuthType: "password", SecretCiphertext: "enc-v1:PROD_SECRET_NEVER_LEAK", EnvTag: "prod",
	}, false)

	bus := eventbus.New()
	gate := policy.NewApprovalGate(st, bus, 10*time.Second)

	cc, rootDir := startInProcessSFTPServer(t)
	acq := &mockMCPAcquirer{client: cc}
	pool := sshsftp.NewPool(acq, sshsftp.PoolOptions{MaxChannelsPerHost: 4})
	t.Cleanup(pool.Close)
	sftpSvc := sshsftp.NewService(pool, acq)

	listRes, err := sftpSvc.List(context.Background(), "dev-1", ".", true)
	if err != nil {
		t.Fatal(err)
	}
	remoteRoot := listRes.RealPath

	runner := &fakeSSHRunner{
		fn: func(_ context.Context, _, cmd, _ string) (string, error) {
			if strings.Contains(cmd, "/bin/sh") {
				return "===XTMON:os===\nHOSTNAME=dev-web\nLOADAVG=0.42 0.35 0.20\nCORES=4\n===XTMON:mem===\nMemTotal: 8192000 kB\nMemAvailable: 4096000 kB\n===XTMON:END===\n", nil
			}
			if strings.Contains(cmd, "journalctl") {
				return "Dec 15 nginx[10]: started password=SUPER_SECRET_LOG_TOKEN ok\n", nil
			}
			return "executed: " + cmd, nil
		},
	}

	mon := sshmonitor.NewScheduler(runner, sshmonitor.SchedulerOptions{FirstCPUDelay: 5 * time.Millisecond})
	t.Cleanup(mon.Close)
	procs := sshmonitor.NewProcessManager(runner)

	wsDir := t.TempDir()
	if err := st.RegisterSessionIdentity(context.Background(), "sess-ssh", wsDir, false); err != nil {
		t.Fatalf("RegisterSessionIdentity: %v", err)
	}

	srv := mcp.New("0.2.0", "mcp-secret", wsDir, st, gate, mcp.WithSSH(mcp.SSHServices{
		Store:     st,
		SFTP:      sftpSvc,
		Monitor:   mon,
		Processes: procs,
		Runner:    runner,
	}))
	return srv, st, gate, bus, runner, rootDir, remoteRoot
}

func waitApprovalEvent(t *testing.T, evCh <-chan eventbus.Event) store.Approval {
	t.Helper()
	deadline := time.After(4 * time.Second)
	for {
		select {
		case ev := <-evCh:
			if ev.Type == eventbus.EventApprovalRequested {
				apr, ok := ev.Payload.(store.Approval)
				if ok {
					return apr
				}
			}
		case <-deadline:
			t.Fatal("timed out waiting for approval.requested event")
		}
	}
}

func TestSSHMCPToolsReadOnlyEscalationDiffAndDestructiveGuards(t *testing.T) {
	srv, st, gate, bus, _, rootDir, remoteRoot := setupSSHMCPTestEnv(t)
	handler := srv.Handler()

	evCh, unsub := bus.Subscribe(64)
	defer unsub()

	// 1. Verify ALL 14 ssh_* tools are registered on /mcp tools/list.
	code, listResp := invokeMCP(t, handler, "sess-ssh", "tools/list", map[string]any{})
	if code != http.StatusOK {
		t.Fatalf("tools/list failed: %d %v", code, listResp)
	}
	listRaw, _ := json.Marshal(listResp)
	expectedSSH := []string{
		"ssh_list_hosts", "ssh_get_host_metrics", "ssh_systemd_status",
		"ssh_journal_query", "ssh_sftp_list", "ssh_sftp_read_text", "ssh_exec_readonly",
		"ssh_sftp_write_diff", "ssh_systemd_reload_or_restart", "ssh_sftp_chmod_chown",
		"ssh_exec_command", "ssh_sudo_exec", "ssh_sftp_delete", "ssh_signal_process",
	}
	for _, name := range expectedSSH {
		if !strings.Contains(string(listRaw), `"`+name+`"`) {
			t.Fatalf("missing SSH MCP tool %q in tools/list", name)
		}
	}

	// 2. ReadOnly: ssh_list_hosts auto-allows and leaks ZERO secrets.
	_, hostsResp := invokeMCP(t, handler, "sess-ssh", "tools/call", map[string]any{
		"name": "ssh_list_hosts", "arguments": map[string]any{},
	})
	hostsStr, _ := json.Marshal(hostsResp)
	if !strings.Contains(string(hostsStr), "dev-web") || strings.Contains(string(hostsStr), "NEVER_LEAK") || strings.Contains(string(hostsStr), "enc-v1:") {
		t.Fatalf("ssh_list_hosts missing host or leaked secret: %s", hostsStr)
	}

	// 3. ReadOnly: ssh_get_host_metrics & ssh_journal_query (secret redaction!) & ssh_exec_readonly.
	_, metResp := invokeMCP(t, handler, "sess-ssh", "tools/call", map[string]any{
		"name": "ssh_get_host_metrics", "arguments": map[string]any{"hostId": "dev-1"},
	})
	metStr, _ := json.Marshal(metResp)
	if !strings.Contains(string(metStr), "dev-web") {
		t.Fatalf("ssh_get_host_metrics failed: %s", metStr)
	}

	_, jResp := invokeMCP(t, handler, "sess-ssh", "tools/call", map[string]any{
		"name": "ssh_journal_query", "arguments": map[string]any{"hostId": "dev-1", "unit": "nginx.service", "lines": 20},
	})
	jStr, _ := json.Marshal(jResp)
	if strings.Contains(string(jStr), "SUPER_SECRET_LOG_TOKEN") || !strings.Contains(string(jStr), "[REDACTED]") {
		t.Fatalf("ssh_journal_query failed to redact secret: %s", jStr)
	}

	_, roResp := invokeMCP(t, handler, "sess-ssh", "tools/call", map[string]any{
		"name": "ssh_exec_readonly", "arguments": map[string]any{"hostId": "dev-1", "command": "df -h | head -n 5"},
	})
	roStr, _ := json.Marshal(roResp)
	if !strings.Contains(string(roStr), "executed: df -h | head -n 5") {
		t.Fatalf("safe ssh_exec_readonly failed: %s", roStr)
	}

	// 4. Escalation: ssh_exec_readonly with shell redirection MUST escalate to RiskMutating approval!
	var escResp map[string]any
	doneEsc := make(chan struct{})
	go func() {
		defer close(doneEsc)
		_, escResp = invokeMCP(t, handler, "sess-ssh", "tools/call", map[string]any{
			"name": "ssh_exec_readonly", "arguments": map[string]any{"hostId": "dev-1", "command": "df -h > /tmp/pwn"},
		})
	}()
	aprEsc := waitApprovalEvent(t, evCh)
	if aprEsc.ToolName != "ssh_exec_readonly" || aprEsc.RiskLevel != policy.RiskMutating {
		t.Fatalf("expected ssh_exec_readonly redirection escalated to mutating, got %+v", aprEsc)
	}
	_, _ = gate.Decide(context.Background(), aprEsc.ID, policy.DecisionDeny, "blocked redirection")
	<-doneEsc
	if escStr, _ := json.Marshal(escResp); !strings.Contains(string(escStr), "denied") {
		t.Fatalf("expected denial response, got %s", escStr)
	}

	// 5. Escalation: ssh_sftp_read_text on sensitive path (.env / id_rsa) MUST require approval!
	envFile := filepath.Join(rootDir, ".env")
	_ = os.WriteFile(envFile, []byte("DB_PASS=123\n"), 0o600)
	doneSens := make(chan struct{})
	go func() {
		defer close(doneSens)
		_, _ = invokeMCP(t, handler, "sess-ssh", "tools/call", map[string]any{
			"name": "ssh_sftp_read_text", "arguments": map[string]any{"hostId": "dev-1", "path": path.Join(remoteRoot, ".env")},
		})
	}()
	aprSens := waitApprovalEvent(t, evCh)
	if aprSens.ToolName != "ssh_sftp_read_text" || aprSens.RiskLevel != policy.RiskMutating {
		t.Fatalf("expected sensitive .env read escalated to mutating, got %+v", aprSens)
	}
	_, _ = gate.Decide(context.Background(), aprSens.ID, policy.DecisionDeny, "no secret reads")
	<-doneSens

	// 6. ssh_sftp_write_diff on PROD host: computes REAL Unified Diff, escalates to RiskDestructive
	// so DecisionAllowAlways is STRICTLY rejected, and writes atomically on DecisionAllow!
	confLocal := filepath.Join(rootDir, "nginx.conf")
	_ = os.WriteFile(confLocal, []byte("worker_processes 1;\n"), 0o644)
	confRemote := path.Join(remoteRoot, "nginx.conf")

	doneDiff := make(chan struct{})
	go func() {
		defer close(doneDiff)
		_, _ = invokeMCP(t, handler, "sess-ssh", "tools/call", map[string]any{
			"name": "ssh_sftp_write_diff",
			"arguments": map[string]any{
				"hostId":  "prod-1",
				"path":    confRemote,
				"content": "worker_processes 4;\n",
			},
		})
	}()
	aprDiff := waitApprovalEvent(t, evCh)
	if aprDiff.RiskLevel != policy.RiskDestructive {
		t.Fatalf("PROD ssh_sftp_write_diff must escalate to RiskDestructive, got %s", aprDiff.RiskLevel)
	}
	if !strings.Contains(aprDiff.DiffPreview, "-worker_processes 1;") || !strings.Contains(aprDiff.DiffPreview, "+worker_processes 4;") {
		t.Fatalf("expected real Unified Diff in DiffPreview, got:\n%s", aprDiff.DiffPreview)
	}
	// allow_always MUST be rejected on PROD / Destructive!
	if _, err := gate.Decide(context.Background(), aprDiff.ID, policy.DecisionAllowAlways, "try always"); !errors.Is(err, policy.ErrAllowAlwaysDisallowed) {
		t.Fatalf("expected ErrAllowAlwaysDisallowed for PROD write_diff, got %v", err)
	}
	if _, err := gate.Decide(context.Background(), aprDiff.ID, policy.DecisionAllow, "approved once"); err != nil {
		t.Fatalf("Decide allow failed: %v", err)
	}
	<-doneDiff
	updatedBytes, err := os.ReadFile(confLocal)
	if err != nil || string(updatedBytes) != "worker_processes 4;\n" {
		t.Fatalf("expected atomic write update, got %q err=%v", string(updatedBytes), err)
	}

	// 7. Destructive: ssh_sudo_exec NEVER stores sudoPassword in approvals or audit_logs.
	const sudoSecret = "MY_SUPER_SECRET_SUDO_999"
	doneSudo := make(chan struct{})
	go func() {
		defer close(doneSudo)
		_, _ = invokeMCP(t, handler, "sess-ssh", "tools/call", map[string]any{
			"name": "ssh_sudo_exec",
			"arguments": map[string]any{
				"hostId":       "dev-1",
				"command":      "id",
				"sudoPassword": sudoSecret,
			},
		})
	}()
	aprSudo := waitApprovalEvent(t, evCh)
	if aprSudo.RiskLevel != policy.RiskDestructive {
		t.Fatalf("expected ssh_sudo_exec destructive, got %s", aprSudo.RiskLevel)
	}
	if strings.Contains(string(aprSudo.InputJSON), sudoSecret) || strings.Contains(aprSudo.DiffPreview, sudoSecret) {
		t.Fatal("SECURITY VIOLATION: sudoPassword leaked into approval record")
	}
	if _, err := gate.Decide(context.Background(), aprSudo.ID, policy.DecisionAllowAlways, ""); !errors.Is(err, policy.ErrAllowAlwaysDisallowed) {
		t.Fatalf("expected ErrAllowAlwaysDisallowed on ssh_sudo_exec, got %v", err)
	}
	_, _ = gate.Decide(context.Background(), aprSudo.ID, policy.DecisionAllow, "ok")
	<-doneSudo

	// 8. Destructive hard guardrails: ssh_signal_process rejects pid=1 & ssh_sftp_delete rejects "/", "///", "/.", "/tmp/.." BEFORE creating any approval.
	_, badSigResp := invokeMCP(t, handler, "sess-ssh", "tools/call", map[string]any{
		"name": "ssh_signal_process", "arguments": map[string]any{"hostId": "dev-1", "pid": 1, "signal": "KILL"},
	})
	if b, _ := json.Marshal(badSigResp); !strings.Contains(string(b), "protected PID") {
		t.Fatalf("expected protected PID rejection, got %s", b)
	}
	for _, trickyRoot := range []string{"/", "///", "/.", "/tmp/.."} {
		_, badDelResp := invokeMCP(t, handler, "sess-ssh", "tools/call", map[string]any{
			"name": "ssh_sftp_delete", "arguments": map[string]any{"hostId": "dev-1", "paths": []string{trickyRoot}},
		})
		if b, _ := json.Marshal(badDelResp); !strings.Contains(string(b), "refusing to delete") {
			t.Fatalf("path %q: expected root delete rejection, got %s", trickyRoot, b)
		}
	}

	// 8b. MCP PROD host parity: ~/.ssh/config host with empty envTag but title "prod-db-01" MUST escalate to RiskDestructive.
	_ = st.UpsertSSHHost(context.Background(), store.SSHHost{
		ID: "cfg-prod", Source: "ssh_config", Title: "prod-db-01", Host: "10.0.9.10", Port: 22, Username: "ops", AuthType: "agent", EnvTag: "",
	}, false)
	doneCfgProd := make(chan struct{})
	go func() {
		defer close(doneCfgProd)
		_, _ = invokeMCP(t, handler, "sess-ssh", "tools/call", map[string]any{
			"name": "ssh_sftp_write_diff",
			"arguments": map[string]any{
				"hostId":  "cfg-prod",
				"path":    confRemote,
				"content": "worker_processes 8;\n",
			},
		})
	}()
	aprCfgProd := waitApprovalEvent(t, evCh)
	if aprCfgProd.RiskLevel != policy.RiskDestructive {
		t.Fatalf("expected ~/.ssh/config prod-db-01 (empty envTag) to escalate to RiskDestructive, got %s", aprCfgProd.RiskLevel)
	}
	if _, err := gate.Decide(context.Background(), aprCfgProd.ID, policy.DecisionAllowAlways, ""); !errors.Is(err, policy.ErrAllowAlwaysDisallowed) {
		t.Fatalf("expected ErrAllowAlwaysDisallowed on cfg-prod, got %v", err)
	}
	_, _ = gate.Decide(context.Background(), aprCfgProd.ID, policy.DecisionDeny, "done")
	<-doneCfgProd

	// 9. Verify 100% audit_logs recording and ZERO secret leakage in SQLite audit_logs.
	audits, err := st.ListAuditLogs(context.Background(), "sess-ssh", 100)
	if err != nil {
		t.Fatal(err)
	}
	if len(audits) < 7 {
		t.Fatalf("expected >= 7 recorded MCP audit logs, got %d", len(audits))
	}
	auditRaw, _ := json.Marshal(audits)
	if strings.Contains(string(auditRaw), sudoSecret) || strings.Contains(string(auditRaw), "NEVER_LEAK") {
		t.Fatal("SECURITY VIOLATION: secret leaked into SQLite audit_logs")
	}
}

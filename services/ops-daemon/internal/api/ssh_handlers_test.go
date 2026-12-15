package api

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/gateway"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/mcp"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/policy"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/scheduler"
	sshconfig "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/config"
	sshdialer "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/dialer"
	sshknownhosts "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/knownhosts"
	sshmonitor "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/monitor"
	sshpty "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/pty"
	sshsftp "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/sftp"
	sshstream "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/stream"
	sshtunnel "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/tunnel"
	sshtypes "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	sshvault "github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/vault"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

func newTestSSHServer(t *testing.T) (*Server, *store.Store, string) {
	t.Helper()
	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })

	bus := eventbus.New()
	gw, err := gateway.New(context.Background(), st, bus)
	if err != nil {
		t.Fatal(err)
	}
	gate := policy.NewApprovalGate(st, bus, 5*time.Second)
	mcpSrv := mcp.New("test", "master-tok", "", st, gate)
	sched := scheduler.New(st, bus, time.Hour)

	home := t.TempDir()
	sshDir := filepath.Join(home, ".ssh")
	_ = os.MkdirAll(sshDir, 0o700)
	_ = os.WriteFile(filepath.Join(sshDir, "config"), []byte("Host cfg-box\n  HostName 10.9.9.9\n  User ec2-user\n"), 0o600)

	env := sshvault.NewEnvelope()
	kh := sshknownhosts.NewVerifier(st)
	cfgMgr := sshconfig.NewManager(st, bus, sshconfig.Options{
		HomeDir:     home,
		ConfigPaths: []string{filepath.Join(sshDir, "config")},
	})
	_ = cfgMgr.Rescan(context.Background())
	dialMgr := sshdialer.NewManager(st, env, kh, bus, sshdialer.Options{})
	ptyMgr := sshpty.NewManager(dialMgr)
	sftpPool := sshsftp.NewPool(dialMgr, sshsftp.PoolOptions{})
	sftpSvc := sshsftp.NewService(sftpPool, dialMgr)
	transfers := sshsftp.NewTransferManager(sftpPool, dialMgr, st)
	probeRunner := sshmonitor.NewSSHProbeRunner(dialMgr)
	monSched := sshmonitor.NewScheduler(probeRunner, sshmonitor.SchedulerOptions{})
	procMgr := sshmonitor.NewProcessManager(probeRunner)
	tunnelMgr := sshtunnel.NewManager(st, dialMgr, bus, sshtunnel.Options{})
	wsHub := sshstream.NewWSHub(ptyMgr, kh, dialMgr)
	wsHub.SetMonitorHandler(monSched)
	wsHub.SetTransferHandler(transfers)
	wsHub.SetZmodemHandler(ptyMgr.Zmodem())
	wsHub.SetTypingNotifier(monSched.NotifyUserTyping)

	t.Cleanup(func() {
		tunnelMgr.Close()
		monSched.Close()
		transfers.Close()
		sftpPool.Close()
		wsHub.Close()
		ptyMgr.CloseAll()
		dialMgr.Close()
		_ = cfgMgr.Close()
		env.Lock()
	})

	srv := New("master-tok", st, bus, gw, gate, mcpSrv, sched, WithSSH(SSHDeps{
		Vault:      env,
		Config:     cfgMgr,
		KnownHosts: kh,
		Dialer:     dialMgr,
		PTY:        ptyMgr,
		WSHub:      wsHub,
		SFTP:       sftpSvc,
		Transfers:  transfers,
		Monitor:    monSched,
		Processes:  procMgr,
		Tunnels:    tunnelMgr,
	}))
	return srv, st, "master-tok"
}

func doAuthReq(handler http.Handler, token, method, path string, body any) *httptest.ResponseRecorder {
	var rBody *bytes.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rBody = bytes.NewReader(b)
	} else {
		rBody = bytes.NewReader(nil)
	}
	req := httptest.NewRequest(method, path, rBody)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

// TestGatewayHandlerStrictlyIsolatesAllSSHRoutes verifies the hard security invariant:
// Micro-VM GatewayHandler MUST return 404 for every /api/ssh/* endpoint and /ws/ssh.
func TestGatewayHandlerStrictlyIsolatesAllSSHRoutes(t *testing.T) {
	srv, _, tok := newTestSSHServer(t)
	gw := srv.GatewayHandler()

	routes := []struct {
		method string
		path   string
	}{
		{http.MethodPost, "/api/ssh/vault/unlock"},
		{http.MethodGet, "/api/ssh/vault/status"},
		{http.MethodPost, "/api/ssh/vault/lock"},
		{http.MethodPost, "/api/ssh/stream-leases"},
		{http.MethodGet, "/ws/ssh"},
		{http.MethodGet, "/api/ssh/hosts"},
		{http.MethodPost, "/api/ssh/hosts"},
		{http.MethodDelete, "/api/ssh/hosts/h1"},
		{http.MethodPost, "/api/ssh/hosts/h1/duplicate"},
		{http.MethodPost, "/api/ssh/hosts/test"},
		{http.MethodPost, "/api/ssh/hosts/ping"},
		{http.MethodPost, "/api/ssh/hosts/h1/disconnect"},
		{http.MethodPost, "/api/ssh/reestablish"},
		{http.MethodGet, "/api/ssh/groups"},
		{http.MethodPost, "/api/ssh/groups"},
		{http.MethodPost, "/api/ssh/groups/reorder"},
		{http.MethodGet, "/api/ssh/identities"},
		{http.MethodPost, "/api/ssh/identities"},
		{http.MethodPost, "/api/ssh/identities/generate-key"},
		{http.MethodGet, "/api/ssh/known-hosts"},
		{http.MethodDelete, "/api/ssh/known-hosts/10.0.0.1:22"},
		{http.MethodGet, "/api/ssh/config/sources"},
		{http.MethodPost, "/api/ssh/config/rescan"},
		{http.MethodPost, "/api/ssh/import"},
		{http.MethodPost, "/api/ssh/export"},
		{http.MethodGet, "/api/ssh/audit"},
		// M2 SFTP, Transfer, and Process routes MUST ALSO return 404 on GatewayHandler
		{http.MethodPost, "/api/ssh/sftp/list"},
		{http.MethodPost, "/api/ssh/sftp/stat"},
		{http.MethodPost, "/api/ssh/sftp/mkdir"},
		{http.MethodPost, "/api/ssh/sftp/rename"},
		{http.MethodPost, "/api/ssh/sftp/delete"},
		{http.MethodPost, "/api/ssh/sftp/chmod-chown"},
		{http.MethodPost, "/api/ssh/sftp/read"},
		{http.MethodPost, "/api/ssh/sftp/write"},
		{http.MethodPost, "/api/ssh/sftp/extract"},
		{http.MethodPost, "/api/ssh/sftp/privilege"},
		{http.MethodPost, "/api/ssh/sftp/upload"},
		{http.MethodPost, "/api/ssh/sftp/download"},
		{http.MethodPost, "/api/ssh/sftp/cross-transfer"},
		{http.MethodGet, "/api/ssh/sftp/transfers"},
		{http.MethodPost, "/api/ssh/sftp/transfers/tx_1/control"},
		{http.MethodPost, "/api/ssh/sftp/transfers/control"},
		{http.MethodGet, "/api/ssh/hosts/h1/processes"},
		{http.MethodPost, "/api/ssh/hosts/h1/processes/signal"},
		// M3 Tunnels, Quick Commands, Bookmarks, and Command History routes MUST return 404 on GatewayHandler
		{http.MethodGet, "/api/ssh/tunnels"},
		{http.MethodPost, "/api/ssh/tunnels"},
		{http.MethodPut, "/api/ssh/tunnels/t1"},
		{http.MethodDelete, "/api/ssh/tunnels/t1"},
		{http.MethodPost, "/api/ssh/tunnels/t1/start"},
		{http.MethodPost, "/api/ssh/tunnels/t1/stop"},
		{http.MethodGet, "/api/ssh/quick-commands"},
		{http.MethodPost, "/api/ssh/quick-commands"},
		{http.MethodPut, "/api/ssh/quick-commands/c1"},
		{http.MethodDelete, "/api/ssh/quick-commands/c1"},
		{http.MethodGet, "/api/ssh/bookmarks"},
		{http.MethodPost, "/api/ssh/bookmarks"},
		{http.MethodPut, "/api/ssh/bookmarks/b1"},
		{http.MethodDelete, "/api/ssh/bookmarks/b1"},
		{http.MethodGet, "/api/ssh/command-history"},
		{http.MethodGet, "/api/ssh/history"},
	}

	for _, rt := range routes {
		rec := doAuthReq(gw, tok, rt.method, rt.path, nil)
		if rec.Code != http.StatusNotFound {
			t.Errorf("SECURITY VIOLATION: GatewayHandler %s %s returned %d, want 404", rt.method, rt.path, rec.Code)
		}
	}
}

func TestSSHControlAPILifecycleVaultAndRedaction(t *testing.T) {
	srv, st, tok := newTestSSHServer(t)
	ctrl := srv.ControlHandler()

	// 1. Unauthenticated request MUST return 401.
	if rec := doAuthReq(ctrl, "", http.MethodGet, "/api/ssh/hosts", nil); rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", rec.Code)
	}

	// 2. Vault starts locked; saving secret while locked MUST return 423 VAULT_LOCKED.
	rec := doAuthReq(ctrl, tok, http.MethodGet, "/api/ssh/vault/status", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"unlocked":false`) {
		t.Fatalf("expected unlocked:false, got %d %s", rec.Code, rec.Body.String())
	}

	const secretPwd = "TOP_SECRET_API_PWD_42"
	rec = doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/hosts", map[string]any{
		"title": "Locked Test", "host": "10.0.0.1", "password": secretPwd,
	})
	if rec.Code != http.StatusLocked || !strings.Contains(rec.Body.String(), `"VAULT_LOCKED"`) {
		t.Fatalf("expected 423 VAULT_LOCKED, got %d %s", rec.Code, rec.Body.String())
	}

	// 3. Unlock vault with 32-byte DEK.
	dek := make([]byte, 32)
	_, _ = rand.Read(dek)
	rec = doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/vault/unlock", map[string]string{
		"dekBase64": base64.StdEncoding.EncodeToString(dek),
	})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"unlocked":true`) {
		t.Fatalf("unlock failed: %d %s", rec.Code, rec.Body.String())
	}

	// 4. Create group + host with secret + duplicate host; verify ZERO secret leakage.
	grpRec := doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/groups", map[string]any{"name": "Prod", "color": "#C85C56"})
	if grpRec.Code != http.StatusOK {
		t.Fatalf("save group: %d %s", grpRec.Code, grpRec.Body.String())
	}
	var grp sshtypes.Group
	_ = json.Unmarshal(grpRec.Body.Bytes(), &grp)

	hostRec := doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/hosts", map[string]any{
		"groupId": grp.ID, "title": "prod-db", "host": "10.10.0.5", "port": 2222,
		"username": "dba", "password": secretPwd, "envTag": "prod",
	})
	if hostRec.Code != http.StatusOK {
		t.Fatalf("save host: %d %s", hostRec.Code, hostRec.Body.String())
	}
	if strings.Contains(hostRec.Body.String(), secretPwd) || strings.Contains(hostRec.Body.String(), "enc-v1:") {
		t.Fatalf("host response leaked secret: %s", hostRec.Body.String())
	}
	var savedHost sshtypes.HostSummary
	_ = json.Unmarshal(hostRec.Body.Bytes(), &savedHost)
	if !savedHost.HasSecret {
		t.Fatal("expected hasSecret=true")
	}

	dupRec := doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/hosts/"+savedHost.ID+"/duplicate", nil)
	if dupRec.Code != http.StatusOK || !strings.Contains(dupRec.Body.String(), `"hasSecret":true`) {
		t.Fatalf("duplicate failed: %d %s", dupRec.Code, dupRec.Body.String())
	}

	// 5. Generate Ed25519 keypair -> private key encrypted in DB, response contains ONLY public key.
	kgRec := doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/identities/generate-key", map[string]any{
		"name": "Navis Key", "algorithm": "ed25519", "comment": "ops@navis",
	})
	if kgRec.Code != http.StatusOK {
		t.Fatalf("generate-key failed: %d %s", kgRec.Code, kgRec.Body.String())
	}
	if strings.Contains(kgRec.Body.String(), "PRIVATE KEY") {
		t.Fatalf("generate-key leaked private key: %s", kgRec.Body.String())
	}
	var kg sshtypes.KeyPairResult
	_ = json.Unmarshal(kgRec.Body.Bytes(), &kg)
	if !strings.HasPrefix(kg.PublicKey, "ssh-ed25519 ") || !kg.Identity.HasSecret {
		t.Fatalf("unexpected keypair result: %+v", kg)
	}

	// 6. Export OpenSSH & JSON must NEVER leak secrets.
	expRec := doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/export", map[string]any{"format": "openssh"})
	if expRec.Code != http.StatusOK || strings.Contains(expRec.Body.String(), secretPwd) || strings.Contains(expRec.Body.String(), "PRIVATE KEY") {
		t.Fatalf("export failed or leaked secrets: %d %s", expRec.Code, expRec.Body.String())
	}

	// 7. Import OpenSSH config snippet.
	impRec := doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/import", map[string]any{
		"format":  "ssh_config",
		"content": "Host imported-1\n  HostName 10.50.0.1\n  User deploy\n  Port 2201\n",
	})
	if impRec.Code != http.StatusOK || !strings.Contains(impRec.Body.String(), `"count":1`) {
		t.Fatalf("import failed: %d %s", impRec.Code, impRec.Body.String())
	}

	// 8. Known hosts list & delete.
	_ = st.UpsertSSHKnownHost(context.Background(), store.SSHKnownHost{
		HostPort: "10.10.0.5:2222", KeyType: "ssh-ed25519", SHA256Fingerprint: "SHA256:123", MD5Fingerprint: "aa:bb", PublicKeyBase64: "AAAA",
	})
	khList := doAuthReq(ctrl, tok, http.MethodGet, "/api/ssh/known-hosts", nil)
	if khList.Code != http.StatusOK || !strings.Contains(khList.Body.String(), "10.10.0.5:2222") {
		t.Fatalf("list known hosts failed: %d %s", khList.Code, khList.Body.String())
	}
	khDel := doAuthReq(ctrl, tok, http.MethodDelete, "/api/ssh/known-hosts/10.10.0.5:2222", nil)
	if khDel.Code != http.StatusOK {
		t.Fatalf("delete known host failed: %d %s", khDel.Code, khDel.Body.String())
	}

	// 9. Config sources & rescan + stream-lease issuance.
	srcRec := doAuthReq(ctrl, tok, http.MethodGet, "/api/ssh/config/sources", nil)
	if srcRec.Code != http.StatusOK || !strings.Contains(srcRec.Body.String(), "config") {
		t.Fatalf("config sources failed: %d %s", srcRec.Code, srcRec.Body.String())
	}
	leaseRec := doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/stream-leases", map[string]string{"hostId": savedHost.ID})
	if leaseRec.Code != http.StatusOK || !strings.Contains(leaseRec.Body.String(), "/ws/ssh") {
		t.Fatalf("stream-leases failed: %d %s", leaseRec.Code, leaseRec.Body.String())
	}

	// 10. Audit log contains UI actions and zero plaintext secret.
	auditRec := doAuthReq(ctrl, tok, http.MethodGet, "/api/ssh/audit", nil)
	if auditRec.Code != http.StatusOK || strings.Contains(auditRec.Body.String(), secretPwd) {
		t.Fatalf("audit failed or leaked secret: %d %s", auditRec.Code, auditRec.Body.String())
	}
}

func TestWriteSshErrMappings(t *testing.T) {
	cases := []struct {
		err        error
		wantStatus int
		wantCode   sshtypes.SshErrorCode
		retryable  bool
	}{
		{sshtypes.NewError(sshtypes.ErrCodeAuthFailed, "bad auth"), http.StatusUnauthorized, sshtypes.ErrCodeAuthFailed, false},
		{sshtypes.NewError(sshtypes.ErrCodeKeyPassphraseRequired, "passphrase needed"), http.StatusUnauthorized, sshtypes.ErrCodeKeyPassphraseRequired, false},
		{sshtypes.NewError(sshtypes.ErrCodeHostKeyMismatch, "key changed"), http.StatusConflict, sshtypes.ErrCodeHostKeyMismatch, false},
		{sshtypes.NewError(sshtypes.ErrCodeVaultLocked, "locked"), http.StatusLocked, sshtypes.ErrCodeVaultLocked, false},
		{sshtypes.NewError(sshtypes.ErrCodeProxyError, "proxy failed"), http.StatusBadGateway, sshtypes.ErrCodeProxyError, true},
		{sshtypes.NewError(sshtypes.ErrCodeUnreachable, "refused"), http.StatusServiceUnavailable, sshtypes.ErrCodeUnreachable, true},
		{store.ErrNotFound, http.StatusNotFound, sshtypes.ErrCodeNotFound, false},
		{context.DeadlineExceeded, http.StatusGatewayTimeout, sshtypes.ErrCodeTimeout, true},
		{errors.New("unexpected boom"), http.StatusInternalServerError, sshtypes.ErrCodeInternal, false},
	}

	for _, tc := range cases {
		rec := httptest.NewRecorder()
		writeSshErr(rec, tc.err)
		if rec.Code != tc.wantStatus {
			t.Errorf("err=%v status=%d want %d", tc.err, rec.Code, tc.wantStatus)
		}
		var env sshtypes.ErrorResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if env.Code != tc.wantCode || env.HTTPStatus != tc.wantStatus || env.Retryable != tc.retryable {
			t.Errorf("err=%v got=%+v want code=%s status=%d retryable=%v", tc.err, env, tc.wantCode, tc.wantStatus, tc.retryable)
		}
		if env.Message == "" || env.Message != env.Error {
			t.Errorf("err=%v expected non-empty Message matching Error, got error=%q message=%q", tc.err, env.Error, env.Message)
		}
	}
}

func TestSSHM2ControlAPIGuardrails(t *testing.T) {
	srv, _, tok := newTestSSHServer(t)
	ctrl := srv.ControlHandler()

	// 1. Process signal MUST reject PID <= 1 with 400 INVALID.
	rec := doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/hosts/h1/processes/signal", map[string]any{
		"pid": 1, "signal": "TERM",
	})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"INVALID"`) {
		t.Fatalf("expected 400 INVALID for pid=1, got %d %s", rec.Code, rec.Body.String())
	}

	// 2. Process signal MUST reject disallowed signals with 400 INVALID.
	rec = doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/hosts/h1/processes/signal", map[string]any{
		"pid": 123, "signal": "SIGHUP",
	})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"INVALID"`) {
		t.Fatalf("expected 400 INVALID for SIGHUP, got %d %s", rec.Code, rec.Body.String())
	}

	// 3. SFTP delete MUST reject root "/" with 400 INVALID.
	rec = doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/sftp/delete", map[string]any{
		"hostId": "h1", "paths": []string{"/"}, "recursive": true,
	})
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"INVALID"`) {
		t.Fatalf("expected 400 INVALID for deleting /, got %d %s", rec.Code, rec.Body.String())
	}

	// 4. SFTP transfers listing returns empty array cleanly.
	rec = doAuthReq(ctrl, tok, http.MethodGet, "/api/ssh/sftp/transfers", nil)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"jobs":[]`) {
		t.Fatalf("expected 200 empty jobs list, got %d %s", rec.Code, rec.Body.String())
	}

	// 5. Disabling SFTP elevation works cleanly and never records sudoPassword in audit logs.
	const fakeSudo = "NEVER_LOG_THIS_SUDO_PWD"
	rec = doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/sftp/privilege", map[string]any{
		"hostId": "h1", "elevated": false, "sudoPassword": fakeSudo,
	})
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"elevated":false`) {
		t.Fatalf("expected 200 elevated:false, got %d %s", rec.Code, rec.Body.String())
	}
	auditRec := doAuthReq(ctrl, tok, http.MethodGet, "/api/ssh/audit", nil)
	if strings.Contains(auditRec.Body.String(), fakeSudo) {
		t.Fatal("SECURITY VIOLATION: sudoPassword leaked into audit logs")
	}
}

func TestSSHM3ControlAPICrud(t *testing.T) {
	srv, st, tok := newTestSSHServer(t)
	ctrl := srv.ControlHandler()

	// Seed a host for FK-scoped tunnel/history/bookmark records.
	_ = st.UpsertSSHHost(context.Background(), store.SSHHost{
		ID: "h-m3", Title: "m3-box", Host: "10.20.0.1", Port: 22, Username: "ops", AuthType: "none",
	}, false)

	// 1. Tunnels CRUD
	tRec := doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/tunnels", map[string]any{
		"hostId": "h-m3", "name": "DB Port", "direction": "local",
		"localAddr": "127.0.0.1", "localPort": 15432, "remoteAddr": "127.0.0.1", "remotePort": 5432,
	})
	if tRec.Code != http.StatusOK || !strings.Contains(tRec.Body.String(), `"DB Port"`) {
		t.Fatalf("save tunnel failed: %d %s", tRec.Code, tRec.Body.String())
	}
	var savedTun struct{ ID string }
	_ = json.Unmarshal(tRec.Body.Bytes(), &savedTun)

	tList := doAuthReq(ctrl, tok, http.MethodGet, "/api/ssh/tunnels?hostId=h-m3", nil)
	if tList.Code != http.StatusOK || !strings.Contains(tList.Body.String(), savedTun.ID) {
		t.Fatalf("list tunnels failed: %d %s", tList.Code, tList.Body.String())
	}
	tDel := doAuthReq(ctrl, tok, http.MethodDelete, "/api/ssh/tunnels/"+savedTun.ID, nil)
	if tDel.Code != http.StatusOK {
		t.Fatalf("delete tunnel failed: %d %s", tDel.Code, tDel.Body.String())
	}

	// 2. Quick Commands CRUD
	qcRec := doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/quick-commands", map[string]any{
		"name": "Nginx Tail", "content": "tail -n ${{lines}} /var/log/nginx/error.log", "execMode": "fill",
	})
	if qcRec.Code != http.StatusOK || !strings.Contains(qcRec.Body.String(), `"Nginx Tail"`) {
		t.Fatalf("save quick command failed: %d %s", qcRec.Code, qcRec.Body.String())
	}
	var savedQC struct{ ID string }
	_ = json.Unmarshal(qcRec.Body.Bytes(), &savedQC)
	qcList := doAuthReq(ctrl, tok, http.MethodGet, "/api/ssh/quick-commands", nil)
	if qcList.Code != http.StatusOK || !strings.Contains(qcList.Body.String(), savedQC.ID) {
		t.Fatalf("list quick commands failed: %d %s", qcList.Code, qcList.Body.String())
	}
	qcDel := doAuthReq(ctrl, tok, http.MethodDelete, "/api/ssh/quick-commands/"+savedQC.ID, nil)
	if qcDel.Code != http.StatusOK {
		t.Fatalf("delete quick command failed: %d %s", qcDel.Code, qcDel.Body.String())
	}

	// 3. Bookmarks CRUD
	bmRec := doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/bookmarks", map[string]any{
		"hostId": "h-m3", "label": "Nginx Conf", "remotePath": "/etc/nginx",
	})
	if bmRec.Code != http.StatusOK || !strings.Contains(bmRec.Body.String(), `/etc/nginx`) {
		t.Fatalf("save bookmark failed: %d %s", bmRec.Code, bmRec.Body.String())
	}
	var savedBM struct{ ID string }
	_ = json.Unmarshal(bmRec.Body.Bytes(), &savedBM)
	bmList := doAuthReq(ctrl, tok, http.MethodGet, "/api/ssh/bookmarks?hostId=h-m3", nil)
	if bmList.Code != http.StatusOK || !strings.Contains(bmList.Body.String(), savedBM.ID) {
		t.Fatalf("list bookmarks failed: %d %s", bmList.Code, bmList.Body.String())
	}
	bmDel := doAuthReq(ctrl, tok, http.MethodDelete, "/api/ssh/bookmarks/"+savedBM.ID, nil)
	if bmDel.Code != http.StatusOK {
		t.Fatalf("delete bookmark failed: %d %s", bmDel.Code, bmDel.Body.String())
	}

	// 4. Command History (both /api/ssh/command-history and /api/ssh/history)
	ec := 0
	_ = st.AppendSSHCommandHistory(context.Background(), store.SSHCommandHistoryEntry{
		ID: "cmd-1", HostID: "h-m3", SessionID: "s1", CommandText: "df -h", CWD: "/var/log", ExitCode: &ec, DurationMs: 12,
	})
	for _, ep := range []string{"/api/ssh/command-history?hostId=h-m3&query=df", "/api/ssh/history?hostId=h-m3"} {
		hRec := doAuthReq(ctrl, tok, http.MethodGet, ep, nil)
		if hRec.Code != http.StatusOK || !strings.Contains(hRec.Body.String(), `"df -h"`) {
			t.Fatalf("GET %s failed: %d %s", ep, hRec.Code, hRec.Body.String())
		}
	}
}

func TestSSHVerifierFindingsVaultEventsImportOverwriteAndOptions(t *testing.T) {
	srv, _, tok := newTestSSHServer(t)
	ctrl := srv.ControlHandler()

	// Finding 4: vault unlock & lock publish ssh.vault.state events on EventBus.
	evCh, unsub := srv.bus.Subscribe(16)
	defer unsub()

	dek := make([]byte, 32)
	_, _ = rand.Read(dek)
	uRec := doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/vault/unlock", map[string]string{
		"dekBase64": base64.StdEncoding.EncodeToString(dek),
	})
	if uRec.Code != http.StatusOK {
		t.Fatalf("unlock failed: %d %s", uRec.Code, uRec.Body.String())
	}
	waitVaultEvent := func(wantUnlocked bool) {
		t.Helper()
		deadline := time.After(2 * time.Second)
		for {
			select {
			case ev := <-evCh:
				if ev.Type != eventSSHVaultState {
					continue
				}
				m, _ := ev.Payload.(map[string]any)
				if m["type"] == "vault.status" && m["unlocked"] == wantUnlocked {
					return
				}
			case <-deadline:
				t.Fatalf("timed out waiting for ssh.vault.state unlocked=%v", wantUnlocked)
			}
		}
	}
	waitVaultEvent(true)

	lRec := doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/vault/lock", nil)
	if lRec.Code != http.StatusOK {
		t.Fatalf("lock failed: %d %s", lRec.Code, lRec.Body.String())
	}
	waitVaultEvent(false)

	// Finding 5: import overwriteExisting + IdentityFilePath/Keepalive harmonization + export.
	cfgText := "Host app-imp\n  HostName 10.60.0.1\n  User deploy\n  Port 2201\n  IdentityFile ~/.ssh/app_key\n  ServerAliveInterval 15\n  ServerAliveCountMax 4\n"
	imp1 := doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/import", map[string]any{
		"format": "ssh_config", "content": cfgText, "overwriteExisting": false,
	})
	if imp1.Code != http.StatusOK {
		t.Fatalf("import 1 failed: %d %s", imp1.Code, imp1.Body.String())
	}
	var res1 struct {
		Imported []sshtypes.HostSummary `json:"imported"`
		Skipped  int                    `json:"skipped"`
	}
	_ = json.Unmarshal(imp1.Body.Bytes(), &res1)
	if len(res1.Imported) != 1 || res1.Skipped != 0 {
		t.Fatalf("expected 1 imported, 0 skipped, got %+v", res1)
	}
	gotOpts := res1.Imported[0].Options
	if len(gotOpts.IdentityFiles) != 1 || gotOpts.IdentityFilePath != gotOpts.IdentityFiles[0] ||
		!strings.HasSuffix(filepath.ToSlash(gotOpts.IdentityFilePath), ".ssh/app_key") ||
		gotOpts.KeepaliveIntervalSec != 15 || gotOpts.ServerAliveInterval != 15 ||
		gotOpts.KeepaliveCountMax != 4 || gotOpts.ServerAliveCountMax != 4 {
		t.Fatalf("options not harmonized on import: %+v", gotOpts)
	}

	// Re-import with overwriteExisting=false -> skipped == 1.
	impSkip := doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/import", map[string]any{
		"format": "ssh_config", "content": cfgText, "overwriteExisting": false,
	})
	var resSkip struct {
		Imported []sshtypes.HostSummary `json:"imported"`
		Skipped  int                    `json:"skipped"`
	}
	_ = json.Unmarshal(impSkip.Body.Bytes(), &resSkip)
	if len(resSkip.Imported) != 0 || resSkip.Skipped != 1 {
		t.Fatalf("expected 0 imported, 1 skipped when overwriteExisting=false, got %+v", resSkip)
	}

	// Re-import with overwriteExisting=true -> updates same host ID with new port.
	cfgText2 := strings.ReplaceAll(cfgText, "Port 2201", "Port 2202")
	impOver := doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/import", map[string]any{
		"format": "ssh_config", "content": cfgText2, "overwriteExisting": true,
	})
	var resOver struct {
		Imported []sshtypes.HostSummary `json:"imported"`
		Skipped  int                    `json:"skipped"`
	}
	_ = json.Unmarshal(impOver.Body.Bytes(), &resOver)
	if len(resOver.Imported) != 1 || resOver.Skipped != 0 || resOver.Imported[0].ID != res1.Imported[0].ID || resOver.Imported[0].Port != 2202 {
		t.Fatalf("expected overwrite same ID with port 2202, got %+v", resOver)
	}

	// Save a manual host using UI option keys (identityFilePath, keepaliveIntervalSec) -> export emits IdentityFile & ServerAliveInterval.
	saveRec := doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/hosts", map[string]any{
		"title": "ui-opts-box", "host": "10.60.0.2", "port": 22, "username": "ops",
		"options": map[string]any{"identityFilePath": "~/.ssh/ui_ed25519", "keepaliveIntervalSec": 25, "keepaliveCountMax": 5},
	})
	if saveRec.Code != http.StatusOK {
		t.Fatalf("save ui-opts-box failed: %d %s", saveRec.Code, saveRec.Body.String())
	}
	var uiHost sshtypes.HostSummary
	_ = json.Unmarshal(saveRec.Body.Bytes(), &uiHost)
	expRec := doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/export", map[string]any{
		"format": "ssh_config", "hostIds": []string{uiHost.ID},
	})
	if expRec.Code != http.StatusOK ||
		!strings.Contains(expRec.Body.String(), "~/.ssh/ui_ed25519") ||
		!strings.Contains(expRec.Body.String(), "ServerAliveInterval 25") ||
		!strings.Contains(expRec.Body.String(), "ServerAliveCountMax 5") {
		t.Fatalf("export missing harmonized IdentityFile/ServerAlive options: %d %s", expRec.Code, expRec.Body.String())
	}

	// Finding 6: ping accepts bounded timeoutMs cleanly.
	pingRec := doAuthReq(ctrl, tok, http.MethodPost, "/api/ssh/hosts/ping", map[string]any{
		"hostIds": []string{}, "timeoutMs": 1500,
	})
	if pingRec.Code != http.StatusOK {
		t.Fatalf("ping with timeoutMs failed: %d %s", pingRec.Code, pingRec.Body.String())
	}
}

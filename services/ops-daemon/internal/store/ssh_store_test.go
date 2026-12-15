package store

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/vault"
)

func TestSSHStoreSchemaCRUDAndZeroPlaintextOnDisk(t *testing.T) {
	ctx := context.Background()
	tmpDir := t.TempDir()
	dbPath := filepath.Join(tmpDir, "ssh-test.db")

	st, err := Open(dbPath)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}

	mode, err := st.JournalMode(ctx)
	if err != nil || strings.ToLower(mode) != "wal" {
		t.Fatalf("expected WAL journal_mode, got %q (err=%v)", mode, err)
	}

	// Unlock vault and encrypt real secrets.
	env := vault.NewEnvelope()
	dek := make([]byte, vault.DEKSize)
	_, _ = rand.Read(dek)
	if err := env.Unlock(dek); err != nil {
		t.Fatalf("Unlock: %v", err)
	}
	defer env.Lock()

	const sentinelHostPwd = "NAVIS_HOST_PLAIN_SECRET_987654321"
	const sentinelIdentKey = "NAVIS_IDENT_PRIVATE_KEY_PLAIN_123456789"

	hostCT, err := env.Encrypt(vault.RecordAAD("ssh_hosts", "host-1"), []byte(`{"password":"`+sentinelHostPwd+`"}`))
	if err != nil {
		t.Fatalf("encrypt host secret: %v", err)
	}
	identCT, err := env.Encrypt(vault.RecordAAD("ssh_identities", "ident-1"), []byte(`{"privateKeyPem":"`+sentinelIdentKey+`"}`))
	if err != nil {
		t.Fatalf("encrypt identity secret: %v", err)
	}

	// Groups CRUD + reorder.
	if err := st.UpsertSSHGroup(ctx, SSHGroup{ID: "grp-root", Name: "Production", Color: "#C85C56", SortOrder: 1}); err != nil {
		t.Fatalf("UpsertSSHGroup root: %v", err)
	}
	if err := st.UpsertSSHGroup(ctx, SSHGroup{ID: "grp-child", ParentID: "grp-root", Name: "DB", SortOrder: 2}); err != nil {
		t.Fatalf("UpsertSSHGroup child: %v", err)
	}
	if err := st.ReorderSSHGroups(ctx, []SSHGroupReorder{
		{ID: "grp-child", ParentID: "", SortOrder: 0},
		{ID: "grp-root", ParentID: "", SortOrder: 1},
	}); err != nil {
		t.Fatalf("ReorderSSHGroups: %v", err)
	}
	groups, err := st.ListSSHGroups(ctx)
	if err != nil || len(groups) != 2 || groups[0].ID != "grp-child" {
		t.Fatalf("unexpected groups after reorder: %+v (err=%v)", groups, err)
	}

	// Identities CRUD + JSON redaction.
	if err := st.UpsertSSHIdentity(ctx, SSHIdentity{
		ID:                   "ident-1",
		Name:                 "Prod Key",
		Kind:                 "private_key",
		Username:             "ubuntu",
		PublicKeyFingerprint: "SHA256:abc",
		SecretCiphertext:     identCT,
	}, false); err != nil {
		t.Fatalf("UpsertSSHIdentity: %v", err)
	}
	gotIdent, err := st.GetSSHIdentity(ctx, "ident-1")
	if err != nil || !gotIdent.HasSecret || gotIdent.SecretCiphertext != identCT {
		t.Fatalf("unexpected identity: %+v (err=%v)", gotIdent, err)
	}
	identJSON, _ := json.Marshal(gotIdent)
	if strings.Contains(string(identJSON), identCT) || strings.Contains(string(identJSON), "SecretCiphertext") {
		t.Fatalf("identity JSON leaked secret: %s", identJSON)
	}

	// Hosts CRUD, stats, JSON redaction.
	if err := st.UpsertSSHHost(ctx, SSHHost{
		ID:               "host-1",
		GroupID:          "grp-root",
		Source:           "manual",
		Title:            "prod-web-01",
		Host:             "10.0.1.10",
		Port:             2222,
		Username:         "ops",
		AuthType:         "password",
		IdentityID:       "ident-1",
		SecretCiphertext: hostCT,
		VerifyHostKey:    true,
		EnvTag:           "prod",
		Favorite:         true,
	}, false); err != nil {
		t.Fatalf("UpsertSSHHost: %v", err)
	}
	if err := st.UpdateSSHHostStats(ctx, "host-1", time.Now().UTC()); err != nil {
		t.Fatalf("UpdateSSHHostStats: %v", err)
	}
	gotHost, err := st.GetSSHHost(ctx, "host-1")
	if err != nil || gotHost.ConnectCount != 1 || gotHost.LastConnectedAt == nil || !gotHost.HasSecret {
		t.Fatalf("unexpected host: %+v (err=%v)", gotHost, err)
	}
	hostJSON, _ := json.Marshal(gotHost)
	if strings.Contains(string(hostJSON), hostCT) || strings.Contains(string(hostJSON), sentinelHostPwd) {
		t.Fatalf("host JSON leaked secret: %s", hostJSON)
	}

	// Preserve secret on metadata-only update.
	gotHost.Title = "prod-web-01-renamed"
	gotHost.SecretCiphertext = ""
	if err := st.UpsertSSHHost(ctx, gotHost, true); err != nil {
		t.Fatalf("UpsertSSHHost preserveSecret: %v", err)
	}
	gotHost2, err := st.GetSSHHost(ctx, "host-1")
	if err != nil || gotHost2.SecretCiphertext != hostCT || gotHost2.Title != "prod-web-01-renamed" {
		t.Fatalf("secret not preserved: %+v (err=%v)", gotHost2, err)
	}

	// Known hosts CRUD.
	if err := st.UpsertSSHKnownHost(ctx, SSHKnownHost{
		HostPort:          "10.0.1.10:2222",
		KeyType:           "ssh-ed25519",
		SHA256Fingerprint: "SHA256:xyz",
		MD5Fingerprint:    "aa:bb:cc",
		PublicKeyBase64:   "AAAA...",
	}); err != nil {
		t.Fatalf("UpsertSSHKnownHost: %v", err)
	}
	khs, err := st.ListSSHKnownHosts(ctx)
	if err != nil || len(khs) != 1 {
		t.Fatalf("ListSSHKnownHosts: %+v (err=%v)", khs, err)
	}

	// Extra 5 tables CRUD check (tunnels, quick_commands, bookmarks, transfer_jobs, command_history).
	if err := st.UpsertSSHTunnel(ctx, SSHTunnel{
		ID: "tun-1", HostID: "host-1", Name: "MySQL", Direction: "local",
		LocalAddr: "127.0.0.1", LocalPort: 3307, RemoteAddr: "127.0.0.1", RemotePort: 3306,
	}); err != nil {
		t.Fatalf("UpsertSSHTunnel: %v", err)
	}
	if err := st.UpsertSSHQuickCommand(ctx, SSHQuickCommand{
		ID: "qc-1", GroupID: "grp-root", Name: "Disk Free", Content: "df -h", ExecMode: "fill",
	}); err != nil {
		t.Fatalf("UpsertSSHQuickCommand: %v", err)
	}
	if err := st.UpsertSSHBookmark(ctx, SSHBookmark{
		ID: "bm-1", HostID: "host-1", Label: "Nginx", RemotePath: "/etc/nginx",
	}); err != nil {
		t.Fatalf("UpsertSSHBookmark: %v", err)
	}
	if err := st.UpsertSSHTransferJob(ctx, SSHTransferJob{
		ID: "tx-1", HostID: "host-1", Direction: "upload", Mode: "file",
		LocalPath: "/tmp/a", RemotePath: "/opt/a", Status: "paused", BytesDone: 10, BytesTotal: 100,
	}); err != nil {
		t.Fatalf("UpsertSSHTransferJob: %v", err)
	}
	exitCode := 0
	if err := st.AppendSSHCommandHistory(ctx, SSHCommandHistoryEntry{
		ID: "hist-1", HostID: "host-1", SessionID: "s1", CommandText: "uname -a", CWD: "/root", ExitCode: &exitCode, DurationMs: 12,
	}); err != nil {
		t.Fatalf("AppendSSHCommandHistory: %v", err)
	}

	// Default transfer job status MUST be "queued" (matching SshTransferStatusSchema).
	if err := st.UpsertSSHTransferJob(ctx, SSHTransferJob{
		ID: "tx-def", HostID: "host-1", Direction: "upload", LocalPath: "/a", RemotePath: "/b",
	}); err != nil {
		t.Fatalf("UpsertSSHTransferJob: %v", err)
	}
	txGot, err := st.GetSSHTransferJob(ctx, "tx-def")
	if err != nil || txGot.Status != "queued" {
		t.Fatalf("expected default transfer job status 'queued', got %+v (err=%v)", txGot, err)
	}

	// Foreign key ON DELETE SET NULL check: deleting group sets host.group_id to empty without failing.
	if err := st.DeleteSSHGroup(ctx, "grp-root"); err != nil {
		t.Fatalf("DeleteSSHGroup: %v", err)
	}
	afterGrpDel, err := st.GetSSHHost(ctx, "host-1")
	if err != nil || afterGrpDel.GroupID != "" {
		t.Fatalf("expected group_id cleared on group delete, got %+v (err=%v)", afterGrpDel, err)
	}

	// Flush WAL and inspect raw SQLite files on disk: ZERO plaintext secrets permitted.
	_, _ = st.db.ExecContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE);")
	if err := st.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	for _, suffix := range []string{"", "-wal", "-shm"} {
		data, rErr := os.ReadFile(dbPath + suffix)
		if rErr != nil {
			continue
		}
		if bytes.Contains(data, []byte(sentinelHostPwd)) {
			t.Fatalf("plaintext host password found in %s%s!", dbPath, suffix)
		}
		if bytes.Contains(data, []byte(sentinelIdentKey)) {
			t.Fatalf("plaintext identity key found in %s%s!", dbPath, suffix)
		}
	}
}

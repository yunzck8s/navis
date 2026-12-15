package config

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/eventbus"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

func TestParseFileIncludeCycleGuardAndFirstMatchWins(t *testing.T) {
	home := t.TempDir()
	sshDir := filepath.Join(home, ".ssh")
	confD := filepath.Join(sshDir, "conf.d")
	if err := os.MkdirAll(confD, 0o700); err != nil {
		t.Fatal(err)
	}

	// Create cyclic Include pair (a.conf <-> b.conf) plus valid hosts.
	aConf := filepath.Join(confD, "a.conf")
	bConf := filepath.Join(confD, "b.conf")
	if err := os.WriteFile(aConf, []byte(`
Include b.conf
Host prod-app
    HostName 10.20.0.10
    User deploy
    Port 2222
    ProxyJump bastion,admin@jump2:2202
    ForwardAgent yes
    IdentityFile ~/.ssh/id_prod
`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(bConf, []byte(`
Include a.conf
Host bastion
    HostName 198.51.100.5
    User ops
`), 0o600); err != nil {
		t.Fatal(err)
	}

	mainCfg := filepath.Join(sshDir, "config")
	if err := os.WriteFile(mainCfg, []byte(`
Include conf.d/*.conf

Host prod-app
    Port 9999 # must be ignored because first-match wins from a.conf

Host *.prod !skip.prod
    User wildcard-user

Host *
    User fallback-user
    ServerAliveInterval 30
    ServerAliveCountMax 5
    IdentityFile ~/.ssh/id_ed25519
`), 0o600); err != nil {
		t.Fatal(err)
	}

	res, err := ParseFile(mainCfg, home)
	if err != nil {
		t.Fatalf("ParseFile: %v", err)
	}
	if !res.CycleDetected {
		t.Fatal("expected CycleDetected=true for a.conf <-> b.conf cycle")
	}
	if len(res.Hosts) != 2 {
		t.Fatalf("expected 2 concrete hosts (prod-app, bastion), got %d: %+v", len(res.Hosts), res.Hosts)
	}

	var prod ParsedHost
	for _, h := range res.Hosts {
		if h.Alias == "prod-app" {
			prod = h
		}
	}
	if prod.HostName != "10.20.0.10" || prod.User != "deploy" || prod.Port != 2222 {
		t.Fatalf("unexpected prod-app fields (first-match-wins violated?): %+v", prod)
	}
	if !prod.ForwardAgent || prod.ServerAliveInterval != 30 || prod.ServerAliveCountMax != 5 {
		t.Fatalf("expected inherited wildcard defaults & ForwardAgent: %+v", prod)
	}
	if len(prod.ProxyJump) != 2 || prod.ProxyJump[0].Host != "bastion" || prod.ProxyJump[1].Username != "admin" || prod.ProxyJump[1].Port != 2202 {
		t.Fatalf("unexpected ProxyJump hops: %+v", prod.ProxyJump)
	}
	if len(prod.IdentityFiles) != 2 || !strings.HasSuffix(prod.IdentityFiles[0], "id_prod") {
		t.Fatalf("expected accumulated IdentityFiles with ~ expansion: %+v", prod.IdentityFiles)
	}
}

func TestExportOpenSSHConfigRedaction(t *testing.T) {
	out := ExportOpenSSHConfig([]ExportHost{
		{
			Alias:               "prod-api",
			HostName:            "10.0.0.5",
			User:                "root",
			Port:                2200,
			IdentityFiles:       []string{"~/.ssh/id_ed25519", "-----BEGIN OPENSSH PRIVATE KEY-----\nsecret"},
			ProxyJump:           []types.ProxyJumpHop{{Username: "ops", Host: "bastion.internal", Port: 2222}},
			ForwardAgent:        true,
			ServerAliveInterval: 45,
			ServerAliveCountMax: 4,
			Note:                "Primary API\nline2",
		},
	})
	if strings.Contains(out, "BEGIN OPENSSH PRIVATE KEY") || strings.Contains(out, "secret") {
		t.Fatalf("exported OpenSSH config leaked private key material:\n%s", out)
	}
	for _, want := range []string{
		"Host prod-api",
		"HostName 10.0.0.5",
		"User root",
		"Port 2200",
		"IdentityFile ~/.ssh/id_ed25519",
		"ProxyJump ops@bastion.internal:2222",
		"ForwardAgent yes",
		"ServerAliveInterval 45",
		"ServerAliveCountMax 4",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("expected %q in exported config:\n%s", want, out)
		}
	}
}

func TestWatcherSyncsAndPreservesUserPrefs(t *testing.T) {
	ctx := context.Background()
	home := t.TempDir()
	sshDir := filepath.Join(home, ".ssh")
	if err := os.MkdirAll(sshDir, 0o700); err != nil {
		t.Fatal(err)
	}
	cfgPath := filepath.Join(sshDir, "config")
	initialCfg := "Host web-01\n  HostName 10.1.1.1\n  User ubuntu\n"
	if err := os.WriteFile(cfgPath, []byte(initialCfg), 0o600); err != nil {
		t.Fatal(err)
	}

	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	bus := eventbus.New()

	mgr := NewManager(st, bus, Options{
		HomeDir:          home,
		ConfigPaths:      []string{cfgPath},
		DebounceInterval: 20 * time.Millisecond,
		WriteStability:   40 * time.Millisecond,
		PollInterval:     80 * time.Millisecond,
	})
	if err := mgr.Start(ctx); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer mgr.Close()

	hosts, err := st.ListSSHHosts(ctx)
	if err != nil || len(hosts) != 1 || hosts[0].Host != "10.1.1.1" || hosts[0].Source != "ssh_config" {
		t.Fatalf("expected 1 discovered host, got %+v (err=%v)", hosts, err)
	}

	// Apply user local preference (favorite + env_tag) and verify rescan preserves it.
	hosts[0].Favorite = true
	hosts[0].EnvTag = "prod"
	if err := st.UpsertSSHHost(ctx, hosts[0], true); err != nil {
		t.Fatal(err)
	}

	updatedCfg := "Host web-01\n  HostName 10.1.1.2\n  User ubuntu\n\nHost db-01\n  HostName 10.1.1.9\n"
	if err := os.WriteFile(cfgPath, []byte(updatedCfg), 0o600); err != nil {
		t.Fatal(err)
	}

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		list, _ := st.ListSSHHosts(ctx)
		if len(list) == 2 {
			for _, h := range list {
				if h.Title == "web-01" {
					if h.Host != "10.1.1.2" {
						t.Fatalf("expected updated IP 10.1.1.2, got %s", h.Host)
					}
					if !h.Favorite || h.EnvTag != "prod" {
						t.Fatalf("user overrides lost after config rescan: %+v", h)
					}
				}
			}
			// Verify original config file was never altered.
			rawAfter, _ := os.ReadFile(cfgPath)
			if string(rawAfter) != updatedCfg {
				t.Fatal("watcher must never modify user ~/.ssh/config")
			}
			return
		}
		time.Sleep(40 * time.Millisecond)
	}
	t.Fatal("timed out waiting for fsnotify rescan to detect db-01")
}

func TestIsWSLUNCPath(t *testing.T) {
	if !IsWSLUNCPath(`\\wsl.localhost\Ubuntu\home\user\.ssh\config`) {
		t.Fatal("expected wsl.localhost to match")
	}
	if !IsWSLUNCPath(`\\wsl$\Debian\home\user\.ssh\config`) {
		t.Fatal("expected wsl$ to match")
	}
	if IsWSLUNCPath(`C:\Users\alice\.ssh\config`) {
		t.Fatal("expected local Windows path not to match WSL UNC")
	}
}

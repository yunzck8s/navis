package vault

import (
	"context"
	"reflect"
	"sync/atomic"
	"testing"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

func TestExternalResolverZeroShellArgsAndCaching(t *testing.T) {
	var (
		calls    atomic.Int32
		lastBin  string
		lastArgs []string
		curTime  = time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	)
	resolver := NewExternalResolver(ExternalOptions{
		CacheTTL: 30 * time.Second,
		GOOS:     "darwin",
		NowFunc:  func() time.Time { return curTime },
		Runner: func(_ context.Context, name string, args ...string) ([]byte, error) {
			calls.Add(1)
			lastBin = name
			lastArgs = append([]string(nil), args...)
			return []byte("top-secret-ext-pwd\n"), nil
		},
	})
	defer resolver.Close()

	// 1. 1Password zero-shell argv + cache hit + TTL expiration + Host invalidation.
	ref := types.ExternalCredRef{Provider: "onepassword", Reference: "op://Prod/DB/password"}
	sec, err := resolver.Resolve(context.Background(), "h1", ref)
	if err != nil || string(sec) != "top-secret-ext-pwd" {
		t.Fatalf("1Password resolve failed: %q err=%v", string(sec), err)
	}
	Zeroize(sec)
	if lastBin != "op" || !reflect.DeepEqual(lastArgs, []string{"read", "--", "op://Prod/DB/password"}) {
		t.Fatalf("unexpected op argv: %s %v", lastBin, lastArgs)
	}
	if calls.Load() != 1 {
		t.Fatalf("expected 1 call, got %d", calls.Load())
	}

	// Second call within TTL hits in-memory cache without re-running binary.
	sec2, err := resolver.Resolve(context.Background(), "h1", ref)
	if err != nil || string(sec2) != "top-secret-ext-pwd" || calls.Load() != 1 {
		t.Fatalf("expected cached hit (calls=1), got calls=%d err=%v", calls.Load(), err)
	}
	Zeroize(sec2)

	// InvalidateHost forces fresh lookup (e.g. after SSH auth failure).
	resolver.InvalidateHost("h1")
	sec3, err := resolver.Resolve(context.Background(), "h1", ref)
	if err != nil || calls.Load() != 2 {
		t.Fatalf("expected re-fetch after InvalidateHost, got calls=%d err=%v", calls.Load(), err)
	}
	Zeroize(sec3)

	// TTL expiry forces fresh lookup.
	curTime = curTime.Add(31 * time.Second)
	sec4, err := resolver.Resolve(context.Background(), "h1", ref)
	if err != nil || calls.Load() != 3 {
		t.Fatalf("expected re-fetch after TTL expiry, got calls=%d err=%v", calls.Load(), err)
	}
	Zeroize(sec4)

	// 2. KeePassXC structured argv with '--' separator.
	_, err = resolver.Resolve(context.Background(), "h2", types.ExternalCredRef{
		Provider:     "keepassxc",
		DatabasePath: "/vault/ops.kdbx",
		EntryTitle:   "SSH/prod-web",
		Field:        "Password",
	})
	if err != nil {
		t.Fatalf("keepassxc resolve failed: %v", err)
	}
	wantKP := []string{"show", "-q", "-s", "-a", "Password", "--", "/vault/ops.kdbx", "SSH/prod-web"}
	if lastBin != "keepassxc-cli" || !reflect.DeepEqual(lastArgs, wantKP) {
		t.Fatalf("unexpected keepassxc argv: %s %v", lastBin, lastArgs)
	}

	// 3. System Keychain on macOS uses 'security' binary directly.
	_, err = resolver.Resolve(context.Background(), "h3", types.ExternalCredRef{
		Provider: "system-keychain",
		Service:  "navis-ssh",
		Account:  "prod-bastion",
	})
	if err != nil {
		t.Fatalf("system-keychain darwin failed: %v", err)
	}
	wantMac := []string{"find-generic-password", "-w", "-s", "navis-ssh", "-a", "prod-bastion"}
	if lastBin != "security" || !reflect.DeepEqual(lastArgs, wantMac) {
		t.Fatalf("unexpected darwin keychain argv: %s %v", lastBin, lastArgs)
	}
}

func TestExternalResolverRejectsFlagAndControlInjection(t *testing.T) {
	called := false
	resolver := NewExternalResolver(ExternalOptions{
		GOOS: "linux",
		Runner: func(_ context.Context, _ string, _ ...string) ([]byte, error) {
			called = true
			return []byte("should-never-run"), nil
		},
	})

	badRefs := []types.ExternalCredRef{
		{Provider: "onepassword", Reference: "--account=evil"},
		{Provider: "onepassword", Reference: "op://Vault/Item\n--flag"},
		{Provider: "onepassword", Reference: "not-op-scheme"},
		{Provider: "keepassxc", DatabasePath: "-evil.kdbx", EntryTitle: "entry"},
		{Provider: "keepassxc", DatabasePath: "/ok.kdbx", EntryTitle: "-inject"},
		{Provider: "keepassxc", DatabasePath: "/ok.kdbx", EntryTitle: "entry\x00null"},
		{Provider: "system-keychain", Service: "-s", Account: "ops"},
		{Provider: "system-keychain", Service: "svc", Account: "ops\r\nwhoami"},
	}

	for _, ref := range badRefs {
		_, err := resolver.Resolve(context.Background(), "h1", ref)
		se, ok := types.AsError(err)
		if !ok || se.Code != types.ErrCodeInvalid {
			t.Errorf("ref=%+v expected INVALID error, got %v", ref, err)
		}
	}
	if called {
		t.Fatal("SECURITY VIOLATION: external runner was invoked despite invalid/injected arguments")
	}
}

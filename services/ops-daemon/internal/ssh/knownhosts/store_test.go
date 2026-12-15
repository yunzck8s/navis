package knownhosts

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"net"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

func genTestPubKey(t *testing.T) ssh.PublicKey {
	t.Helper()
	pub, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	sshPub, err := ssh.NewPublicKey(pub)
	if err != nil {
		t.Fatal(err)
	}
	return sshPub
}

func TestKnownHostsFirstSeenMismatchAndDecisions(t *testing.T) {
	ctx := context.Background()
	st, err := store.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()

	v := NewVerifier(st, WithPromptTimeout(2*time.Second))
	key1 := genTestPubKey(t)
	key2 := genTestPubKey(t)

	if fp := SHA256Fingerprint(key1); !strings.HasPrefix(fp, "SHA256:") {
		t.Fatalf("unexpected SHA256 fp: %q", fp)
	}
	if fp := MD5Fingerprint(key1); !strings.Contains(fp, ":") {
		t.Fatalf("unexpected MD5 fp: %q", fp)
	}

	prompts := make(chan types.HostKeyPrompt, 4)
	v.SetPromptEmitter(func(p types.HostKeyPrompt) {
		prompts <- p
	})

	addr := &net.TCPAddr{IP: net.ParseIP("127.0.0.1"), Port: 2222}

	// 1. First seen -> accept_once (allowed, NOT saved to SQLite).
	done := make(chan error, 1)
	go func() {
		cb := v.HostKeyCallback(ctx, "host-1", true, VerifyHooks{})
		done <- cb("example.com:2222", addr, key1)
	}()
	p := <-prompts
	if p.Reason != "first_seen" || p.HostPort != "example.com:2222" {
		t.Fatalf("unexpected first_seen prompt: %+v", p)
	}
	if err := v.Decide(p.PromptID, DecisionAcceptOnce); err != nil {
		t.Fatalf("Decide accept_once: %v", err)
	}
	if err := <-done; err != nil {
		t.Fatalf("expected accept_once to succeed, got %v", err)
	}
	if list, _ := st.ListSSHKnownHosts(ctx); len(list) != 0 {
		t.Fatalf("accept_once must not persist to SQLite, got %+v", list)
	}

	// 2. First seen -> accept_save (persisted; subsequent check passes immediately).
	go func() {
		cb := v.HostKeyCallback(ctx, "host-1", true, VerifyHooks{})
		done <- cb("example.com:2222", addr, key1)
	}()
	p = <-prompts
	if err := v.Decide(p.PromptID, DecisionAcceptSave); err != nil {
		t.Fatalf("Decide accept_save: %v", err)
	}
	if err := <-done; err != nil {
		t.Fatalf("expected accept_save to succeed, got %v", err)
	}

	// Subsequent verification with same key should NOT emit any prompt.
	cb := v.HostKeyCallback(ctx, "host-1", true, VerifyHooks{})
	if err := cb("example.com:2222", addr, key1); err != nil {
		t.Fatalf("expected cached known_host match, got %v", err)
	}
	select {
	case unexpected := <-prompts:
		t.Fatalf("unexpected prompt on known key: %+v", unexpected)
	default:
	}

	// 3. Key changed -> reject returns HOST_KEY_MISMATCH (409).
	go func() {
		cb := v.HostKeyCallback(ctx, "host-1", true, VerifyHooks{})
		done <- cb("example.com:2222", addr, key2)
	}()
	p = <-prompts
	if p.Reason != "changed" || p.PreviousSHA256 != SHA256Fingerprint(key1) {
		t.Fatalf("unexpected mismatch prompt: %+v", p)
	}
	if err := v.Decide(p.PromptID, DecisionReject); err != nil {
		t.Fatalf("Decide reject: %v", err)
	}
	err = <-done
	if se, ok := types.AsError(err); !ok || se.Code != types.ErrCodeHostKeyMismatch || se.HTTPStatus != 409 {
		t.Fatalf("expected HOST_KEY_MISMATCH/409, got %v", err)
	}

	// 4. Timeout returns HOST_KEY_UNTRUSTED.
	vShort := NewVerifier(st, WithPromptTimeout(60*time.Millisecond))
	vShort.SetPromptEmitter(func(_ types.HostKeyPrompt) {})
	err = vShort.HostKeyCallback(ctx, "host-2", true, VerifyHooks{})("fresh.example:22", addr, key2)
	if se, ok := types.AsError(err); !ok || se.Code != types.ErrCodeHostKeyUntrusted {
		t.Fatalf("expected HOST_KEY_UNTRUSTED on timeout, got %v", err)
	}
}

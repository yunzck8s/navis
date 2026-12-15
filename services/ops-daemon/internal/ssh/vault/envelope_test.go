package vault

import (
	"bytes"
	"crypto/rand"
	"strings"
	"sync"
	"testing"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

func TestEnvelopeLifecycleAndSecurity(t *testing.T) {
	env := NewEnvelope()
	if env.IsUnlocked() {
		t.Fatal("new envelope should start locked")
	}

	aad := RecordAAD("ssh_hosts", "host-1")
	if aad != "ssh:ssh_hosts:host-1" {
		t.Fatalf("unexpected AAD: %q", aad)
	}

	// Locked vault MUST fail with VAULT_LOCKED (423) and NEVER fall back to plaintext.
	if _, err := env.Encrypt(aad, []byte("top-secret")); err == nil {
		t.Fatal("expected error encrypting while locked")
	} else if se, ok := types.AsError(err); !ok || se.Code != types.ErrCodeVaultLocked || se.HTTPStatus != 423 {
		t.Fatalf("expected VAULT_LOCKED/423, got %+v", err)
	}
	if _, err := env.Decrypt(aad, "enc-v1:AAAA:BBBB"); err == nil {
		t.Fatal("expected error decrypting while locked")
	} else if se, ok := types.AsError(err); !ok || se.Code != types.ErrCodeVaultLocked {
		t.Fatalf("expected VAULT_LOCKED, got %+v", err)
	}

	// Reject wrong DEK length.
	if err := env.Unlock([]byte("too-short")); err == nil {
		t.Fatal("expected error for invalid DEK length")
	}

	dek := make([]byte, DEKSize)
	if _, err := rand.Read(dek); err != nil {
		t.Fatalf("rand DEK: %v", err)
	}
	if err := env.Unlock(dek); err != nil {
		t.Fatalf("Unlock: %v", err)
	}
	if !env.IsUnlocked() {
		t.Fatal("expected unlocked after Unlock")
	}

	// Mutating caller's slice must not affect internal DEK copy.
	Zeroize(dek)
	for i, b := range dek {
		if b != 0 {
			t.Fatalf("Zeroize failed at index %d", i)
		}
	}

	plain := []byte(`{"password":"correct-horse-battery-staple"}`)
	c1, err := env.Encrypt(aad, plain)
	if err != nil {
		t.Fatalf("Encrypt #1: %v", err)
	}
	c2, err := env.Encrypt(aad, plain)
	if err != nil {
		t.Fatalf("Encrypt #2: %v", err)
	}
	if !strings.HasPrefix(c1, CipherPrefix) {
		t.Fatalf("missing %s prefix: %q", CipherPrefix, c1)
	}
	if c1 == c2 {
		t.Fatal("expected distinct random nonces per Encrypt call")
	}
	if strings.Contains(c1, "correct-horse-battery-staple") {
		t.Fatal("ciphertext must not contain plaintext")
	}

	got, err := env.Decrypt(aad, c1)
	if err != nil {
		t.Fatalf("Decrypt: %v", err)
	}
	if !bytes.Equal(got, plain) {
		t.Fatalf("decrypted mismatch: got %q want %q", got, plain)
	}

	// AAD mismatch MUST fail authentication.
	if _, err := env.Decrypt(RecordAAD("ssh_hosts", "host-2"), c1); err == nil {
		t.Fatal("expected AAD mismatch failure")
	}

	// Plaintext or malformed strings MUST be rejected.
	if _, err := env.Decrypt(aad, "plain-v1:c2VjcmV0"); err == nil {
		t.Fatal("expected rejection of non-enc-v1 payload")
	}
	if _, err := env.Decrypt(aad, c1+"tampered"); err == nil {
		t.Fatal("expected rejection of tampered ciphertext")
	}

	// Lock zeroizes DEK and re-locks.
	env.Lock()
	if env.IsUnlocked() {
		t.Fatal("expected locked after Lock()")
	}
	if _, err := env.Decrypt(aad, c1); err == nil {
		t.Fatal("expected VAULT_LOCKED after Lock()")
	}
}

func TestEnvelopeConcurrentRace(t *testing.T) {
	env := NewEnvelope()
	dek := make([]byte, DEKSize)
	_, _ = rand.Read(dek)
	if err := env.Unlock(dek); err != nil {
		t.Fatal(err)
	}

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			aad := RecordAAD("ssh_hosts", "concurrent")
			for j := 0; j < 25; j++ {
				ct, err := env.Encrypt(aad, []byte("secret-payload"))
				if err != nil {
					t.Errorf("Encrypt: %v", err)
					return
				}
				pt, err := env.Decrypt(aad, ct)
				if err != nil || string(pt) != "secret-payload" {
					t.Errorf("Decrypt: %v %q", err, pt)
					return
				}
			}
		}()
	}
	wg.Wait()
	env.Lock()
}

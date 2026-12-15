// Package vault implements the in-memory per-machine DEK holder and AES-256-GCM
// credential envelope (enc-v1) for SSH secrets. Plaintext fallback is strictly prohibited.
package vault

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"runtime"
	"strings"
	"sync"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

const (
	// DEKSize is the required 256-bit Data Encryption Key length in bytes.
	DEKSize = 32
	// NonceSize is the standard 96-bit AES-GCM nonce size in bytes.
	NonceSize = 12
	// CipherPrefix tags versioned AES-256-GCM envelopes stored in SQLite.
	CipherPrefix = "enc-v1:"
)

// Envelope holds a 32-byte per-machine DEK exclusively in host RAM and
// performs authenticated AES-256-GCM encryption/decryption bound to record AAD.
type Envelope struct {
	mu  sync.RWMutex
	dek []byte
}

// NewEnvelope creates a locked Envelope.
func NewEnvelope() *Envelope {
	return &Envelope{}
}

// RecordAAD returns the canonical Associated Data binding a ciphertext to its
// SQLite table and record primary key ("ssh:<tableName>:<recordId>").
func RecordAAD(tableName, recordID string) string {
	return "ssh:" + tableName + ":" + recordID
}

// Zeroize overwrites every byte in b with zero to minimize credential lifetime in RAM.
func Zeroize(b []byte) {
	for i := range b {
		b[i] = 0
	}
	runtime.KeepAlive(b)
}

// Unlock loads a copy of a 32-byte DEK into memory. Any previously held DEK is
// zeroized before replacement.
func (e *Envelope) Unlock(dek []byte) error {
	if len(dek) != DEKSize {
		return types.NewError(
			types.ErrCodeInvalid,
			fmt.Sprintf("vault: DEK must be exactly %d bytes (got %d)", DEKSize, len(dek)),
		)
	}
	copied := make([]byte, DEKSize)
	copy(copied, dek)

	e.mu.Lock()
	if e.dek != nil {
		Zeroize(e.dek)
	}
	e.dek = copied
	e.mu.Unlock()
	return nil
}

// IsUnlocked reports whether a valid 32-byte DEK is currently held in memory.
func (e *Envelope) IsUnlocked() bool {
	if e == nil {
		return false
	}
	e.mu.RLock()
	ok := len(e.dek) == DEKSize
	e.mu.RUnlock()
	return ok
}

// Lock zeroizes the in-memory DEK and transitions the vault to locked state.
func (e *Envelope) Lock() {
	if e == nil {
		return
	}
	e.mu.Lock()
	if e.dek != nil {
		Zeroize(e.dek)
		e.dek = nil
	}
	e.mu.Unlock()
}

// Encrypt seals plaintext using AES-256-GCM bound to aad and returns
// "enc-v1:<base64Nonce>:<base64CipherAndTag>". Never falls back to plaintext.
func (e *Envelope) Encrypt(aad string, plaintext []byte) (string, error) {
	if e == nil {
		return "", types.NewError(types.ErrCodeVaultLocked, "credential vault is locked")
	}
	if strings.TrimSpace(aad) == "" {
		return "", types.NewError(types.ErrCodeInvalid, "vault: AAD is required")
	}

	e.mu.RLock()
	if len(e.dek) != DEKSize {
		e.mu.RUnlock()
		return "", types.NewError(types.ErrCodeVaultLocked, "credential vault is locked")
	}
	block, err := aes.NewCipher(e.dek)
	e.mu.RUnlock()
	if err != nil {
		return "", types.WrapError(types.ErrCodeInternal, "vault: init AES cipher", err)
	}

	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", types.WrapError(types.ErrCodeInternal, "vault: init AES-GCM", err)
	}

	nonce := make([]byte, NonceSize)
	if _, err := rand.Read(nonce); err != nil {
		return "", types.WrapError(types.ErrCodeInternal, "vault: generate nonce", err)
	}

	sealed := gcm.Seal(nil, nonce, plaintext, []byte(aad))
	return CipherPrefix +
		base64.StdEncoding.EncodeToString(nonce) + ":" +
		base64.StdEncoding.EncodeToString(sealed), nil
}

// Decrypt authenticates and opens an "enc-v1:<base64Nonce>:<base64CipherAndTag>"
// ciphertext using aad. Never accepts plaintext or non-enc-v1 values.
func (e *Envelope) Decrypt(aad string, ciphertext string) ([]byte, error) {
	if e == nil {
		return nil, types.NewError(types.ErrCodeVaultLocked, "credential vault is locked")
	}
	if strings.TrimSpace(aad) == "" {
		return nil, types.NewError(types.ErrCodeInvalid, "vault: AAD is required")
	}

	e.mu.RLock()
	if len(e.dek) != DEKSize {
		e.mu.RUnlock()
		return nil, types.NewError(types.ErrCodeVaultLocked, "credential vault is locked")
	}
	block, err := aes.NewCipher(e.dek)
	e.mu.RUnlock()
	if err != nil {
		return nil, types.WrapError(types.ErrCodeInternal, "vault: init AES cipher", err)
	}

	rest, ok := strings.CutPrefix(ciphertext, CipherPrefix)
	if !ok {
		return nil, types.NewError(types.ErrCodeInvalid, "vault: ciphertext missing enc-v1 prefix")
	}
	nonceB64, sealedB64, ok := strings.Cut(rest, ":")
	if !ok || nonceB64 == "" || sealedB64 == "" {
		return nil, types.NewError(types.ErrCodeInvalid, "vault: malformed enc-v1 envelope")
	}

	nonce, err := base64.StdEncoding.DecodeString(nonceB64)
	if err != nil || len(nonce) != NonceSize {
		return nil, types.NewError(types.ErrCodeInvalid, "vault: invalid enc-v1 nonce")
	}
	sealed, err := base64.StdEncoding.DecodeString(sealedB64)
	if err != nil {
		return nil, types.NewError(types.ErrCodeInvalid, "vault: invalid enc-v1 payload")
	}

	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, types.WrapError(types.ErrCodeInternal, "vault: init AES-GCM", err)
	}
	if len(sealed) < gcm.Overhead() {
		return nil, types.NewError(types.ErrCodeInvalid, "vault: truncated ciphertext")
	}

	plain, err := gcm.Open(nil, nonce, sealed, []byte(aad))
	if err != nil {
		return nil, types.WrapError(types.ErrCodeInvalid, "vault: decrypt failed (invalid key, AAD mismatch, or tampered ciphertext)", err)
	}
	return plain, nil
}

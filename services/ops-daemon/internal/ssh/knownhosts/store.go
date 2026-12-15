// Package knownhosts implements SSH host key fingerprinting, SQLite-backed
// verification, and handshake-pausing human verification prompts (10m timeout).
package knownhosts

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

const (
	// DefaultPromptTimeout matches §3.2: handshake pauses up to 10 minutes waiting
	// for accept_save / accept_once / reject.
	DefaultPromptTimeout = 10 * time.Minute

	DecisionAcceptSave = "accept_save"
	DecisionAcceptOnce = "accept_once"
	DecisionReject     = "reject"
)

// SHA256Fingerprint returns the OpenSSH "SHA256:..." host key fingerprint.
func SHA256Fingerprint(pub ssh.PublicKey) string {
	return ssh.FingerprintSHA256(pub)
}

// MD5Fingerprint returns the legacy colon-separated MD5 host key fingerprint.
func MD5Fingerprint(pub ssh.PublicKey) string {
	return ssh.FingerprintLegacyMD5(pub)
}

// NormalizeHostPort returns canonical lowercase "host:port" (or "[ipv6]:port").
func NormalizeHostPort(host string, port int) string {
	if port <= 0 {
		port = 22
	}
	h := strings.ToLower(strings.TrimSpace(host))
	h = strings.TrimPrefix(strings.TrimSuffix(h, "]"), "[")
	return net.JoinHostPort(h, strconv.Itoa(port))
}

// NormalizeAddr parses a hostname or host:port into canonical host:port.
func NormalizeAddr(hostname string, remote net.Addr) string {
	trimmed := strings.TrimSpace(hostname)
	if host, portStr, err := net.SplitHostPort(trimmed); err == nil {
		p, _ := strconv.Atoi(portStr)
		return NormalizeHostPort(host, p)
	}
	if trimmed != "" {
		return NormalizeHostPort(trimmed, 22)
	}
	if remote != nil {
		if host, portStr, err := net.SplitHostPort(remote.String()); err == nil {
			p, _ := strconv.Atoi(portStr)
			return NormalizeHostPort(host, p)
		}
	}
	return NormalizeHostPort("unknown", 22)
}

// VerifyHooks lets the dialer pause handshake timeouts and update host state
// while awaiting an interactive host key decision.
type VerifyHooks struct {
	OnPromptStart  func(prompt types.HostKeyPrompt)
	OnPromptFinish func()
}

type pendingPrompt struct {
	prompt types.HostKeyPrompt
	ch     chan string
}

// Verifier validates SSH server host keys against SQLite ssh_known_hosts and
// coordinates interactive prompts with the WebSocket hub.
type Verifier struct {
	store         *store.Store
	promptTimeout time.Duration

	mu      sync.Mutex
	emitter func(types.HostKeyPrompt)
	pending map[string]*pendingPrompt
}

// Option configures Verifier behavior.
type Option func(*Verifier)

// WithPromptTimeout overrides the default 10-minute host key decision timeout.
func WithPromptTimeout(d time.Duration) Option {
	return func(v *Verifier) {
		if d > 0 {
			v.promptTimeout = d
		}
	}
}

// NewVerifier constructs a SQLite-backed host key Verifier.
func NewVerifier(st *store.Store, opts ...Option) *Verifier {
	v := &Verifier{
		store:         st,
		promptTimeout: DefaultPromptTimeout,
		pending:       make(map[string]*pendingPrompt),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(v)
		}
	}
	return v
}

// SetPromptEmitter registers the callback invoked whenever a host key requires user approval.
func (v *Verifier) SetPromptEmitter(fn func(types.HostKeyPrompt)) {
	v.mu.Lock()
	v.emitter = fn
	v.mu.Unlock()
}

// PendingCount returns the number of currently blocked host key prompts.
func (v *Verifier) PendingCount() int {
	v.mu.Lock()
	defer v.mu.Unlock()
	return len(v.pending)
}

// Decide resolves a blocked host key verification prompt ("accept_save" | "accept_once" | "reject").
func (v *Verifier) Decide(promptID, decision string) error {
	switch decision {
	case DecisionAcceptSave, DecisionAcceptOnce, DecisionReject:
	default:
		return types.NewError(types.ErrCodeInvalid, fmt.Sprintf("invalid host key decision %q", decision))
	}

	v.mu.Lock()
	p, ok := v.pending[promptID]
	if ok {
		delete(v.pending, promptID)
	}
	v.mu.Unlock()

	if !ok {
		return types.NewError(types.ErrCodeNotFound, "host key prompt not found or already resolved")
	}

	select {
	case p.ch <- decision:
	default:
	}
	return nil
}

// HostKeyCallback builds an ssh.HostKeyCallback bound to ctx and hostID.
// When verify is false, host keys are accepted without prompting (explicit opt-out).
func (v *Verifier) HostKeyCallback(ctx context.Context, hostID string, verify bool, hooks VerifyHooks) ssh.HostKeyCallback {
	if !verify {
		return ssh.InsecureIgnoreHostKey()
	}
	return func(hostname string, remote net.Addr, key ssh.PublicKey) error {
		hostPort := NormalizeAddr(hostname, remote)
		keyType := key.Type()
		sha256FP := SHA256Fingerprint(key)
		md5FP := MD5Fingerprint(key)
		pubB64 := base64.StdEncoding.EncodeToString(key.Marshal())

		var (
			reason         = "first_seen"
			previousSHA256 string
		)
		if v.store != nil {
			existing, err := v.store.GetSSHKnownHost(ctx, hostPort)
			if err == nil {
				if existing.PublicKeyBase64 == pubB64 {
					_ = v.store.TouchSSHKnownHost(ctx, hostPort, time.Now().UTC())
					return nil
				}
				reason = "changed"
				previousSHA256 = existing.SHA256Fingerprint
			} else if !errors.Is(err, store.ErrNotFound) {
				return types.WrapError(types.ErrCodeInternal, "lookup known_hosts", err)
			}
		}

		prompt := types.HostKeyPrompt{
			PromptID:       newPromptID(),
			HostID:         hostID,
			HostPort:       hostPort,
			KeyType:        keyType,
			SHA256:         sha256FP,
			MD5:            md5FP,
			Reason:         reason,
			PreviousSHA256: previousSHA256,
		}

		pend := &pendingPrompt{
			prompt: prompt,
			ch:     make(chan string, 1),
		}

		v.mu.Lock()
		emitter := v.emitter
		if emitter == nil {
			v.mu.Unlock()
			return hostKeyRejectErr(reason, hostPort, sha256FP, previousSHA256, "no interactive host key verifier attached")
		}
		v.pending[prompt.PromptID] = pend
		v.mu.Unlock()

		defer func() {
			v.mu.Lock()
			delete(v.pending, prompt.PromptID)
			v.mu.Unlock()
			if hooks.OnPromptFinish != nil {
				hooks.OnPromptFinish()
			}
		}()

		if hooks.OnPromptStart != nil {
			hooks.OnPromptStart(prompt)
		}
		emitter(prompt)

		timer := time.NewTimer(v.promptTimeout)
		defer timer.Stop()

		select {
		case decision := <-pend.ch:
			switch decision {
			case DecisionAcceptSave:
				if v.store != nil {
					now := time.Now().UTC()
					if err := v.store.UpsertSSHKnownHost(ctx, store.SSHKnownHost{
						HostPort:          hostPort,
						KeyType:           keyType,
						SHA256Fingerprint: sha256FP,
						MD5Fingerprint:    md5FP,
						PublicKeyBase64:   pubB64,
						FirstTrustedAt:    now,
						LastTrustedAt:     now,
					}); err != nil {
						return types.WrapError(types.ErrCodeInternal, "save known_host", err)
					}
				}
				return nil
			case DecisionAcceptOnce:
				return nil
			default:
				return hostKeyRejectErr(reason, hostPort, sha256FP, previousSHA256, "rejected by user")
			}
		case <-timer.C:
			return hostKeyRejectErr(reason, hostPort, sha256FP, previousSHA256, "host key verification timed out")
		case <-ctx.Done():
			return hostKeyRejectErr(reason, hostPort, sha256FP, previousSHA256, "connection cancelled while verifying host key")
		}
	}
}

func hostKeyRejectErr(reason, hostPort, sha256FP, prevSHA256, detail string) *types.SshError {
	code := types.ErrCodeHostKeyUntrusted
	msg := fmt.Sprintf("host key for %s (%s) not trusted: %s", hostPort, sha256FP, detail)
	var details []string
	if reason == "changed" {
		code = types.ErrCodeHostKeyMismatch
		msg = fmt.Sprintf("host key mismatch for %s: %s", hostPort, detail)
		details = []string{
			"received: " + sha256FP,
			"expected: " + prevSHA256,
		}
	}
	err := types.NewError(code, msg)
	err.SshReason = reason
	err.Details = details
	return err
}

func newPromptID() string {
	var raw [8]byte
	_, _ = rand.Read(raw[:])
	return "hk_" + hex.EncodeToString(raw[:])
}

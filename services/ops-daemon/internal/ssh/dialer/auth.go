package dialer

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/knownhosts"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/vault"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/store"
)

const (
	// DefaultAuth2FATimeout gives users up to 10 minutes (>= 120s minimum per §3.2)
	// to enter OTP / TOTP / hardware token responses during keyboard-interactive auth.
	DefaultAuth2FATimeout = 10 * time.Minute
)

// OTPPromptRegex prevents automatic password autofill into OTP / 2FA challenge prompts (§3.2).
var OTPPromptRegex = regexp.MustCompile(`(?i)(验证码|动态口令|otp|totp|passcode|verification code|authenticator)`)

// IsOTPPrompt reports whether a keyboard-interactive name, instruction, or question
// asks for a one-time passcode rather than a static password.
func IsOTPPrompt(name, instruction string, questions []string) bool {
	if OTPPromptRegex.MatchString(name) || OTPPromptRegex.MatchString(instruction) {
		return true
	}
	for _, q := range questions {
		if OTPPromptRegex.MatchString(q) {
			return true
		}
	}
	return false
}

// Auth2FAHooks lets the dialer pause handshake timeout and update host state while awaiting 2FA.
type Auth2FAHooks struct {
	OnPromptStart  func(prompt types.Auth2FAPrompt)
	OnPromptFinish func()
}

type auth2FAResponse struct {
	answers   []string
	cancelled bool
}

type pending2FA struct {
	prompt types.Auth2FAPrompt
	ch     chan auth2FAResponse
}

// Auth2FAHub coordinates interactive keyboard-interactive / 2FA prompts across active handshakes.
type Auth2FAHub struct {
	timeout time.Duration

	mu      sync.Mutex
	emitter func(types.Auth2FAPrompt)
	pending map[string]*pending2FA
}

// NewAuth2FAHub creates a keyboard-interactive 2FA coordinator.
func NewAuth2FAHub(timeout time.Duration) *Auth2FAHub {
	if timeout <= 0 {
		timeout = DefaultAuth2FATimeout
	}
	return &Auth2FAHub{
		timeout: timeout,
		pending: make(map[string]*pending2FA),
	}
}

// SetEmitter registers the callback that forwards 2FA challenges to WebSocket clients.
func (h *Auth2FAHub) SetEmitter(fn func(types.Auth2FAPrompt)) {
	h.mu.Lock()
	h.emitter = fn
	h.mu.Unlock()
}

// Reply resolves a pending keyboard-interactive 2FA prompt.
func (h *Auth2FAHub) Reply(promptID string, answers []string, cancelled bool) error {
	h.mu.Lock()
	p, ok := h.pending[promptID]
	if ok {
		delete(h.pending, promptID)
	}
	h.mu.Unlock()
	if !ok {
		return types.NewError(types.ErrCodeNotFound, "2FA prompt not found or already resolved")
	}
	cp := append([]string(nil), answers...)
	select {
	case p.ch <- auth2FAResponse{answers: cp, cancelled: cancelled}:
	default:
	}
	return nil
}

// Challenge implements ssh.KeyboardInteractiveChallenge with OTP autofill protection.
func (h *Auth2FAHub) Challenge(
	ctx context.Context,
	hostID string,
	passwordFallback string,
	allowAutofill bool,
	hooks Auth2FAHooks,
) ssh.KeyboardInteractiveChallenge {
	return func(name, instruction string, questions []string, echos []bool) ([]string, error) {
		if len(questions) == 0 {
			return nil, nil
		}

		// Never autofill static password into OTP / 2FA challenges.
		if allowAutofill && passwordFallback != "" &&
			len(questions) == 1 && len(echos) == 1 && !echos[0] &&
			!IsOTPPrompt(name, instruction, questions) {
			return []string{passwordFallback}, nil
		}

		items := make([]types.Auth2FAPromptItem, len(questions))
		for i, q := range questions {
			echo := false
			if i < len(echos) {
				echo = echos[i]
			}
			items[i] = types.Auth2FAPromptItem{Prompt: q, Echo: echo}
		}

		prompt := types.Auth2FAPrompt{
			PromptID:    new2FAPromptID(),
			HostID:      hostID,
			Name:        name,
			Instruction: instruction,
			Prompts:     items,
		}
		pend := &pending2FA{
			prompt: prompt,
			ch:     make(chan auth2FAResponse, 1),
		}

		h.mu.Lock()
		emitter := h.emitter
		if emitter == nil {
			h.mu.Unlock()
			return nil, types.NewError(types.ErrCodeAuthFailed, "interactive 2FA required but no prompt handler is attached")
		}
		h.pending[prompt.PromptID] = pend
		h.mu.Unlock()

		defer func() {
			h.mu.Lock()
			delete(h.pending, prompt.PromptID)
			h.mu.Unlock()
			if hooks.OnPromptFinish != nil {
				hooks.OnPromptFinish()
			}
		}()

		if hooks.OnPromptStart != nil {
			hooks.OnPromptStart(prompt)
		}
		emitter(prompt)

		timer := time.NewTimer(h.timeout)
		defer timer.Stop()

		select {
		case resp := <-pend.ch:
			if resp.cancelled {
				return nil, types.NewError(types.ErrCodeAuthFailed, "2FA authentication cancelled by user")
			}
			out := make([]string, len(questions))
			copy(out, resp.answers)
			return out, nil
		case <-timer.C:
			return nil, types.NewError(types.ErrCodeTimeout, "2FA authentication timed out")
		case <-ctx.Done():
			return nil, types.NewError(types.ErrCodeAuthFailed, "2FA authentication aborted")
		}
	}
}

type resolvedAuth struct {
	methods            []ssh.AuthMethod
	closers            []io.Closer
	passphraseRequired bool
}

type authMaterials struct {
	password      string
	privateKeys   []keyEntry
	identityFiles []string
	authOrder     []string
	authType      string
}

type keyEntry struct {
	pemBytes   []byte
	passphrase []byte
}

func (m *authMaterials) zeroize() {
	for i := range m.privateKeys {
		vault.Zeroize(m.privateKeys[i].pemBytes)
		vault.Zeroize(m.privateKeys[i].passphrase)
	}
	m.privateKeys = nil
	m.password = ""
}

func resolveHostAuthMaterials(
	ctx context.Context,
	st *store.Store,
	env *vault.Envelope,
	extResolver *vault.ExternalResolver,
	h store.SSHHost,
	opts types.HostOptions,
	overrideSecret *types.SecretPayload,
) (*authMaterials, error) {
	mat := &authMaterials{
		identityFiles: append([]string(nil), opts.IdentityFiles...),
		authOrder:     append([]string(nil), opts.AuthOrder...),
		authType:      h.AuthType,
	}
	if opts.IdentityFilePath != "" {
		found := false
		for _, p := range mat.identityFiles {
			if p == opts.IdentityFilePath {
				found = true
				break
			}
		}
		if !found {
			mat.identityFiles = append([]string{opts.IdentityFilePath}, mat.identityFiles...)
		}
	}

	applyPayload := func(p types.SecretPayload) {
		if p.Password != "" && mat.password == "" {
			mat.password = p.Password
		}
		if p.PrivateKeyPEM != "" {
			mat.privateKeys = append(mat.privateKeys, keyEntry{
				pemBytes:   []byte(p.PrivateKeyPEM),
				passphrase: []byte(p.Passphrase),
			})
		} else if p.Passphrase != "" && len(mat.privateKeys) > 0 && len(mat.privateKeys[0].passphrase) == 0 {
			mat.privateKeys[0].passphrase = []byte(p.Passphrase)
		}
	}

	if overrideSecret != nil && overrideSecret.HasAny() {
		applyPayload(*overrideSecret)
	}

	if h.SecretCiphertext != "" {
		raw, err := env.Decrypt(vault.RecordAAD("ssh_hosts", h.ID), h.SecretCiphertext)
		if err != nil {
			mat.zeroize()
			return nil, err
		}
		var payload types.SecretPayload
		uErr := json.Unmarshal(raw, &payload)
		vault.Zeroize(raw)
		if uErr != nil {
			mat.zeroize()
			return nil, types.WrapError(types.ErrCodeInvalid, "corrupt host credential payload", uErr)
		}
		applyPayload(payload)
	}

	if h.IdentityID != "" && st != nil {
		ident, err := st.GetSSHIdentity(ctx, h.IdentityID)
		if err != nil {
			if !errors.Is(err, store.ErrNotFound) {
				mat.zeroize()
				return nil, err
			}
		} else if ident.SecretCiphertext != "" {
			raw, err := env.Decrypt(vault.RecordAAD("ssh_identities", ident.ID), ident.SecretCiphertext)
			if err != nil {
				mat.zeroize()
				return nil, err
			}
			var payload types.SecretPayload
			uErr := json.Unmarshal(raw, &payload)
			vault.Zeroize(raw)
			if uErr != nil {
				mat.zeroize()
				return nil, types.WrapError(types.ErrCodeInvalid, "corrupt identity credential payload", uErr)
			}
			applyPayload(payload)
		}
	}

	if extResolver != nil && len(h.ExternalCredJSON) > 0 && string(h.ExternalCredJSON) != "{}" {
		var extRef types.ExternalCredRef
		if err := json.Unmarshal(h.ExternalCredJSON, &extRef); err == nil && extRef.Provider != "" && extRef.Provider != "none" {
			secBytes, err := extResolver.Resolve(ctx, h.ID, extRef)
			if err != nil {
				mat.zeroize()
				return nil, err
			}
			if len(secBytes) > 0 {
				if strings.Contains(string(secBytes), "-----BEGIN ") {
					pemCopy := make([]byte, len(secBytes))
					copy(pemCopy, secBytes)
					mat.privateKeys = append(mat.privateKeys, keyEntry{pemBytes: pemCopy})
				} else if mat.password == "" {
					mat.password = string(secBytes)
				}
				vault.Zeroize(secBytes)
			}
		}
	}

	return mat, nil
}

func buildSSHAuthMethods(
	ctx context.Context,
	hostID string,
	mat *authMaterials,
	hub *Auth2FAHub,
	hooks Auth2FAHooks,
) (resolvedAuth, error) {
	var res resolvedAuth
	defer mat.zeroize()

	order := mat.authOrder
	if len(order) == 0 {
		if len(mat.privateKeys) > 0 || len(mat.identityFiles) > 0 || mat.authType == "publickey" || mat.authType == "private_key" {
			order = []string{"publickey", "agent", "keyboard-interactive", "password"}
		} else if mat.authType == "password" {
			order = []string{"password", "keyboard-interactive", "agent", "publickey"}
		} else if mat.authType == "interactive" {
			order = []string{"keyboard-interactive", "publickey", "agent", "password"}
		} else {
			order = []string{"agent", "publickey", "keyboard-interactive", "password"}
		}
	}

	seen := make(map[string]bool)
	for _, step := range order {
		step = strings.ToLower(strings.TrimSpace(step))
		if seen[step] {
			continue
		}
		seen[step] = true

		switch step {
		case "publickey":
			var signers []ssh.Signer
			for _, ke := range mat.privateKeys {
				signer, needsPass, err := parsePrivateKey(ke.pemBytes, ke.passphrase)
				if needsPass {
					res.passphraseRequired = true
					continue
				}
				if err == nil && signer != nil {
					signers = append(signers, signer)
				}
			}
			for _, p := range mat.identityFiles {
				rawKey, err := readIdentityFile(p)
				if err != nil {
					continue
				}
				var pass []byte
				if len(mat.privateKeys) > 0 {
					pass = mat.privateKeys[0].passphrase
				}
				signer, needsPass, err := parsePrivateKey(rawKey, pass)
				vault.Zeroize(rawKey)
				if needsPass {
					res.passphraseRequired = true
					continue
				}
				if err == nil && signer != nil {
					signers = append(signers, signer)
				}
			}
			if len(signers) > 0 {
				res.methods = append(res.methods, ssh.PublicKeys(signers...))
			}

		case "agent":
			if ag, closer, err := dialSSHAgent(); err == nil {
				res.closers = append(res.closers, closer)
				res.methods = append(res.methods, ssh.PublicKeysCallback(ag.Signers))
			}

		case "keyboard-interactive":
			if hub != nil {
				allowAutofill := mat.authType != "interactive" && mat.password != ""
				res.methods = append(res.methods, ssh.KeyboardInteractive(
					hub.Challenge(ctx, hostID, mat.password, allowAutofill, hooks),
				))
			}

		case "password":
			if mat.password != "" {
				pwd := mat.password
				res.methods = append(res.methods, ssh.Password(pwd))
			}
		}
	}

	if len(res.methods) == 0 && res.passphraseRequired {
		for _, c := range res.closers {
			_ = c.Close()
		}
		return resolvedAuth{}, types.NewError(types.ErrCodeKeyPassphraseRequired, "private key requires a passphrase")
	}

	return res, nil
}

func parsePrivateKey(pemBytes, passphrase []byte) (ssh.Signer, bool, error) {
	if len(pemBytes) == 0 {
		return nil, false, errors.New("empty private key")
	}
	if len(passphrase) > 0 {
		signer, err := ssh.ParsePrivateKeyWithPassphrase(pemBytes, passphrase)
		return signer, false, err
	}
	signer, err := ssh.ParsePrivateKey(pemBytes)
	if err != nil {
		var passErr *ssh.PassphraseMissingError
		if errors.As(err, &passErr) {
			return nil, true, err
		}
		return nil, false, err
	}
	return signer, false, nil
}

func readIdentityFile(path string) ([]byte, error) {
	p := strings.TrimSpace(path)
	if p == "" {
		return nil, os.ErrNotExist
	}
	if strings.HasPrefix(p, "~/") || strings.HasPrefix(p, `~\`) {
		if h, err := os.UserHomeDir(); err == nil {
			p = filepath.Join(h, p[2:])
		}
	}
	info, err := os.Stat(p)
	if err != nil || info.IsDir() || info.Size() > 256*1024 {
		return nil, errors.New("invalid identity file")
	}
	return os.ReadFile(p)
}

// GenerateKeyPair creates a fresh pure-Go Ed25519 or RSA-4096 SSH keypair.
// Callers MUST encrypt privatePEM via vault.Envelope and zeroize privatePEM immediately.
func GenerateKeyPair(algorithm, comment, passphrase string) (privatePEM []byte, publicKey, sha256FP, md5FP, normAlg string, err error) {
	alg := strings.ToLower(strings.TrimSpace(algorithm))
	if alg == "" {
		alg = "ed25519"
	}

	var (
		privKey any
		sshPub  ssh.PublicKey
	)
	switch alg {
	case "ed25519":
		pub, priv, genErr := ed25519.GenerateKey(rand.Reader)
		if genErr != nil {
			return nil, "", "", "", "", types.WrapError(types.ErrCodeInternal, "generate ed25519 key", genErr)
		}
		privKey = priv
		sshPub, err = ssh.NewPublicKey(pub)
		if err != nil {
			return nil, "", "", "", "", types.WrapError(types.ErrCodeInternal, "encode ed25519 public key", err)
		}
		normAlg = "ed25519"
	case "rsa-4096", "rsa", "rsa4096":
		priv, genErr := rsa.GenerateKey(rand.Reader, 4096)
		if genErr != nil {
			return nil, "", "", "", "", types.WrapError(types.ErrCodeInternal, "generate rsa-4096 key", genErr)
		}
		privKey = priv
		sshPub, err = ssh.NewPublicKey(&priv.PublicKey)
		if err != nil {
			return nil, "", "", "", "", types.WrapError(types.ErrCodeInternal, "encode rsa public key", err)
		}
		normAlg = "rsa4096"
	default:
		return nil, "", "", "", "", types.NewError(types.ErrCodeInvalid, fmt.Sprintf("unsupported key algorithm %q (expected ed25519 or rsa-4096)", algorithm))
	}

	var block *pem.Block
	if passphrase != "" {
		block, err = ssh.MarshalPrivateKeyWithPassphrase(privKey, comment, []byte(passphrase))
	} else {
		block, err = ssh.MarshalPrivateKey(privKey, comment)
	}
	if err != nil {
		return nil, "", "", "", "", types.WrapError(types.ErrCodeInternal, "marshal OpenSSH private key", err)
	}

	privatePEM = pem.EncodeToMemory(block)
	pubLine := strings.TrimSpace(string(ssh.MarshalAuthorizedKey(sshPub)))
	if c := strings.TrimSpace(comment); c != "" {
		pubLine += " " + c
	}
	return privatePEM, pubLine, knownhosts.SHA256Fingerprint(sshPub), knownhosts.MD5Fingerprint(sshPub), normAlg, nil
}

func new2FAPromptID() string {
	var raw [8]byte
	_, _ = rand.Read(raw[:])
	return "2fa_" + hex.EncodeToString(raw[:])
}

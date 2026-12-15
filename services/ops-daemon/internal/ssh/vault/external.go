package vault

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

const (
	defaultExternalCacheTTL = 60 * time.Second
	defaultExternalTimeout  = 10 * time.Second
)

// CommandRunner runs an external binary with an explicit argv array (NEVER a shell).
type CommandRunner func(ctx context.Context, name string, args ...string) ([]byte, error)

// ExternalOptions customizes ExternalResolver TTL, timeout, OS platform, and runner (for tests).
type ExternalOptions struct {
	CacheTTL time.Duration
	Timeout  time.Duration
	GOOS     string
	Runner   CommandRunner
	NowFunc  func() time.Time
}

type cachedExternalSecret struct {
	hostID    string
	secret    []byte
	expiresAt time.Time
}

// ExternalResolver resolves SSH credentials from OS Keychain, KeePassXC, or 1Password
// using strictly validated zero-shell exec.Command argv invocations and a short-TTL
// zeroizable memory cache.
type ExternalResolver struct {
	ttl     time.Duration
	timeout time.Duration
	goos    string
	runner  CommandRunner
	nowFunc func() time.Time

	mu    sync.Mutex
	cache map[string]*cachedExternalSecret
}

// NewExternalResolver constructs an ExternalResolver with safe defaults.
func NewExternalResolver(opts ExternalOptions) *ExternalResolver {
	if opts.CacheTTL <= 0 {
		opts.CacheTTL = defaultExternalCacheTTL
	}
	if opts.Timeout <= 0 {
		opts.Timeout = defaultExternalTimeout
	}
	if opts.GOOS == "" {
		opts.GOOS = runtime.GOOS
	}
	if opts.Runner == nil {
		opts.Runner = defaultExecRunner
	}
	if opts.NowFunc == nil {
		opts.NowFunc = time.Now
	}
	return &ExternalResolver{
		ttl:     opts.CacheTTL,
		timeout: opts.Timeout,
		goos:    opts.GOOS,
		runner:  opts.Runner,
		nowFunc: opts.NowFunc,
		cache:   make(map[string]*cachedExternalSecret),
	}
}

func defaultExecRunner(ctx context.Context, name string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	return cmd.Output()
}

// Resolve retrieves a credential for hostID from ref (system-keychain | keepassxc | onepassword).
// The caller MUST zeroize the returned slice after use.
func (r *ExternalResolver) Resolve(ctx context.Context, hostID string, ref types.ExternalCredRef) ([]byte, error) {
	provider := strings.ToLower(strings.TrimSpace(ref.Provider))
	if provider == "" || provider == "none" {
		return nil, nil
	}

	rawRef := strings.TrimSpace(ref.Reference)
	if rawRef == "" {
		rawRef = strings.TrimSpace(ref.Ref)
	}
	if rawRef != "" {
		if err := validateExternalArg("reference", rawRef); err != nil {
			return nil, err
		}
	}
	if ref.DatabasePath != "" {
		if err := validateExternalArg("databasePath", ref.DatabasePath); err != nil {
			return nil, err
		}
	}
	if ref.EntryTitle != "" {
		if err := validateExternalArg("entryTitle", ref.EntryTitle); err != nil {
			return nil, err
		}
	}
	if ref.Service != "" {
		if err := validateExternalArg("service", ref.Service); err != nil {
			return nil, err
		}
	}
	if ref.Account != "" {
		if err := validateExternalArg("account", ref.Account); err != nil {
			return nil, err
		}
	}
	if ref.Field != "" {
		if err := validateExternalArg("field", ref.Field); err != nil {
			return nil, err
		}
	}

	cacheKey := strings.Join([]string{hostID, provider, ref.DatabasePath, ref.EntryTitle, ref.Service, ref.Account, rawRef, ref.Field}, "\x00")
	now := r.nowFunc()

	r.mu.Lock()
	if ent, ok := r.cache[cacheKey]; ok {
		if now.Before(ent.expiresAt) {
			cp := make([]byte, len(ent.secret))
			copy(cp, ent.secret)
			r.mu.Unlock()
			return cp, nil
		}
		Zeroize(ent.secret)
		delete(r.cache, cacheKey)
	}
	r.mu.Unlock()

	bin, args, err := r.buildCommand(provider, ref, rawRef)
	if err != nil {
		return nil, err
	}

	execCtx, cancel := context.WithTimeout(ctx, r.timeout)
	defer cancel()

	out, err := r.runner(execCtx, bin, args...)
	if err != nil {
		Zeroize(out)
		return nil, types.WrapError(types.ErrCodeAuthFailed, fmt.Sprintf("external credential provider %q failed", provider), err)
	}

	trimmed := bytes.TrimRight(out, "\r\n")
	secretCopy := make([]byte, len(trimmed))
	copy(secretCopy, trimmed)
	Zeroize(out)

	if len(secretCopy) == 0 {
		return nil, types.NewError(types.ErrCodeAuthFailed, fmt.Sprintf("external credential provider %q returned empty secret", provider))
	}

	cachedCopy := make([]byte, len(secretCopy))
	copy(cachedCopy, secretCopy)
	r.mu.Lock()
	if old, ok := r.cache[cacheKey]; ok {
		Zeroize(old.secret)
	}
	r.cache[cacheKey] = &cachedExternalSecret{
		hostID:    hostID,
		secret:    cachedCopy,
		expiresAt: r.nowFunc().Add(r.ttl),
	}
	r.mu.Unlock()

	return secretCopy, nil
}

// InvalidateHost evicts and zeroizes all cached external credentials for hostID
// (automatically triggered on SSH auth failure).
func (r *ExternalResolver) InvalidateHost(hostID string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for k, ent := range r.cache {
		if ent.hostID == hostID || hostID == "" {
			Zeroize(ent.secret)
			delete(r.cache, k)
		}
	}
}

// Close zeroizes and clears the entire external credential cache.
func (r *ExternalResolver) Close() {
	r.InvalidateHost("")
}

func (r *ExternalResolver) buildCommand(provider string, ref types.ExternalCredRef, reference string) (string, []string, error) {
	switch provider {
	case "onepassword", "1password", "op":
		if err := validateExternalArg("reference", reference); err != nil {
			return "", nil, err
		}
		if !strings.HasPrefix(reference, "op://") {
			return "", nil, types.NewError(types.ErrCodeInvalid, "1Password reference must start with op://")
		}
		return "op", []string{"read", "--", reference}, nil

	case "keepassxc":
		dbPath := strings.TrimSpace(ref.DatabasePath)
		entryPath := strings.TrimSpace(ref.EntryTitle)
		attr := strings.TrimSpace(ref.Field)
		if dbPath == "" || entryPath == "" {
			// Allow "dbPath::entryPath" or "dbPath::entryPath::attr" combined syntax.
			parts := strings.Split(reference, "::")
			if len(parts) < 2 {
				return "", nil, types.NewError(types.ErrCodeInvalid, "keepassxc requires databasePath+entryTitle or dbPath::entryPath reference")
			}
			if dbPath == "" {
				dbPath = strings.TrimSpace(parts[0])
			}
			if entryPath == "" {
				entryPath = strings.TrimSpace(parts[1])
			}
			if len(parts) >= 3 && attr == "" {
				attr = strings.TrimSpace(parts[2])
			}
		}
		if err := validateExternalArg("keepassxc.dbPath", dbPath); err != nil {
			return "", nil, err
		}
		if err := validateExternalArg("keepassxc.entryPath", entryPath); err != nil {
			return "", nil, err
		}
		if attr == "" {
			attr = "Password"
		}
		if err := validateExternalArg("keepassxc.attr", attr); err != nil {
			return "", nil, err
		}
		return "keepassxc-cli", []string{"show", "-q", "-s", "-a", attr, "--", dbPath, entryPath}, nil

	case "system-keychain", "os_keychain", "keychain":
		service := strings.TrimSpace(ref.Service)
		account := strings.TrimSpace(ref.Account)
		if account == "" {
			if service == "" {
				if svc, acc, ok := strings.Cut(reference, ":"); ok {
					service = strings.TrimSpace(svc)
					account = strings.TrimSpace(acc)
				} else {
					service = "navis-ssh"
					account = reference
				}
			} else {
				account = reference
			}
		}
		if service == "" {
			service = "navis-ssh"
		}
		if err := validateExternalArg("keychain.service", service); err != nil {
			return "", nil, err
		}
		if err := validateExternalArg("keychain.account", account); err != nil {
			return "", nil, err
		}
		switch r.goos {
		case "darwin":
			return "security", []string{"find-generic-password", "-w", "-s", service, "-a", account}, nil
		case "linux":
			return "secret-tool", []string{"lookup", "service", service, "account", account}, nil
		default:
			return "", nil, types.NewError(types.ErrCodeInvalid, fmt.Sprintf("system-keychain CLI lookup is not supported on %s (use built-in DPAPI vault)", r.goos))
		}

	default:
		return "", nil, types.NewError(types.ErrCodeInvalid, fmt.Sprintf("unsupported external credential provider %q", provider))
	}
}

func validateExternalArg(name, val string) error {
	if strings.TrimSpace(val) == "" {
		return types.NewError(types.ErrCodeInvalid, fmt.Sprintf("external credential %s is required", name))
	}
	if strings.HasPrefix(val, "-") {
		return types.NewError(types.ErrCodeInvalid, fmt.Sprintf("external credential %s must not start with '-'", name))
	}
	for i := 0; i < len(val); i++ {
		c := val[i]
		if c < 0x20 || c == 0x7f {
			return types.NewError(types.ErrCodeInvalid, fmt.Sprintf("external credential %s contains forbidden control character", name))
		}
	}
	return nil
}

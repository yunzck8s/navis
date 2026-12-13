package pipe

import (
	"context"
	"errors"
	"fmt"
	"net"
	"path/filepath"
	"strings"
)

// ErrUnauthorizedPeer is returned when a Named Pipe client fails peer verification.
var ErrUnauthorizedPeer = errors.New("pipe: unauthorized peer")

// PeerIdentity describes the verified Windows client process connected to the Named Pipe.
type PeerIdentity struct {
	PID            uint32 `json:"pid"`
	UserSID        string `json:"userSid"`
	Username       string `json:"username,omitempty"`
	ExecutablePath string `json:"executablePath"`
}

// PeerVerifier validates an accepted Named Pipe connection before RPC traffic is permitted.
type PeerVerifier interface {
	Verify(ctx context.Context, conn net.Conn) (*PeerIdentity, error)
}

// FuncPeerVerifier adapts a plain function to the PeerVerifier interface.
type FuncPeerVerifier func(ctx context.Context, conn net.Conn) (*PeerIdentity, error)

func (f FuncPeerVerifier) Verify(ctx context.Context, conn net.Conn) (*PeerIdentity, error) {
	return f(ctx, conn)
}

// StrictPolicy configures StrictPeerVerifier.
type StrictPolicy struct {
	// RequireSameUser enforces that the client's Windows user SID matches ExpectedSID
	// (defaults to the server process's own user SID if ExpectedSID is empty).
	RequireSameUser bool

	// ExpectedSID overrides the required user SID when RequireSameUser is true.
	ExpectedSID string

	// AllowedSIDs lists explicitly permitted user SIDs. If non-empty, the peer's
	// UserSID must be in this list (takes precedence over RequireSameUser).
	AllowedSIDs []string

	// AllowedExecutables restricts callers by executable path or basename
	// (case-insensitive). Entries containing a path separator are matched against
	// the full normalized executable path; bare names (e.g. "navis.exe") match the
	// executable's basename. Empty allows any executable from an authorized SID.
	AllowedExecutables []string

	// CustomCheck is an optional additional validation hook invoked after SID and
	// executable checks succeed.
	CustomCheck func(id *PeerIdentity) error
}

// MatchAllowedExecutable reports whether exePath matches at least one allowed pattern.
func MatchAllowedExecutable(exePath string, allowed []string) bool {
	if len(allowed) == 0 {
		return true
	}
	cleaned := strings.ToLower(filepath.Clean(exePath))
	base := strings.ToLower(filepath.Base(cleaned))
	for _, entry := range allowed {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		if strings.ContainsAny(entry, `\/`) {
			if strings.ToLower(filepath.Clean(entry)) == cleaned {
				return true
			}
		} else {
			if strings.ToLower(entry) == base {
				return true
			}
		}
	}
	return false
}

// ValidateIdentity evaluates a StrictPolicy against an extracted PeerIdentity.
func (p StrictPolicy) ValidateIdentity(id *PeerIdentity, defaultSID string) error {
	if id == nil {
		return fmt.Errorf("%w: missing peer identity", ErrUnauthorizedPeer)
	}
	if id.PID == 0 {
		return fmt.Errorf("%w: invalid peer PID 0", ErrUnauthorizedPeer)
	}
	if id.UserSID == "" {
		return fmt.Errorf("%w: missing peer user SID", ErrUnauthorizedPeer)
	}

	if len(p.AllowedSIDs) > 0 {
		matched := false
		for _, sid := range p.AllowedSIDs {
			if strings.EqualFold(strings.TrimSpace(sid), id.UserSID) {
				matched = true
				break
			}
		}
		if !matched {
			return fmt.Errorf("%w: peer SID %s is not in allowed SIDs", ErrUnauthorizedPeer, id.UserSID)
		}
	} else if p.RequireSameUser {
		wantSID := strings.TrimSpace(p.ExpectedSID)
		if wantSID == "" {
			wantSID = defaultSID
		}
		if wantSID == "" {
			return fmt.Errorf("%w: cannot determine expected user SID", ErrUnauthorizedPeer)
		}
		if !strings.EqualFold(id.UserSID, wantSID) {
			return fmt.Errorf("%w: peer SID %s does not match required SID %s", ErrUnauthorizedPeer, id.UserSID, wantSID)
		}
	}

	if len(p.AllowedExecutables) > 0 {
		if id.ExecutablePath == "" {
			return fmt.Errorf("%w: missing peer executable path", ErrUnauthorizedPeer)
		}
		if !MatchAllowedExecutable(id.ExecutablePath, p.AllowedExecutables) {
			return fmt.Errorf("%w: executable %q is not permitted", ErrUnauthorizedPeer, id.ExecutablePath)
		}
	}

	if p.CustomCheck != nil {
		if err := p.CustomCheck(id); err != nil {
			return fmt.Errorf("%w: %v", ErrUnauthorizedPeer, err)
		}
	}
	return nil
}

type peerIdentityCtxKey struct{}

// ContextWithPeerIdentity attaches a verified PeerIdentity to ctx.
func ContextWithPeerIdentity(ctx context.Context, id *PeerIdentity) context.Context {
	return context.WithValue(ctx, peerIdentityCtxKey{}, id)
}

// PeerIdentityFromContext retrieves the verified PeerIdentity from ctx, if present.
func PeerIdentityFromContext(ctx context.Context) (*PeerIdentity, bool) {
	id, ok := ctx.Value(peerIdentityCtxKey{}).(*PeerIdentity)
	return id, ok && id != nil
}

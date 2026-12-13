// Package fsguard provides Navis Cowork's directory policy engine, hidefs
// sensitive-file filtering, and Linux FUSE mount facade.
package fsguard

import (
	"github.com/yunzck8s/navis/services/fsguard/internal/fusefs"
	"github.com/yunzck8s/navis/services/fsguard/pkg/policy"
)

// Re-export portable policy types and constructors at the root fsguard package
// so callers (including guestd) can import github.com/yunzck8s/navis/services/fsguard
// directly as fsguard.PolicyEngine.
type (
	PolicyEngine = policy.PolicyEngine
	Config       = policy.Config
	Operation    = policy.Operation
	PolicyError  = policy.PolicyError
)

var (
	DefaultHideGlobs = policy.DefaultHideGlobs

	ErrAccessDenied  = policy.ErrAccessDenied
	ErrReadOnly      = policy.ErrReadOnly
	ErrNotFound      = policy.ErrNotFound
	ErrDeleteBlocked = policy.ErrDeleteBlocked
	ErrDisabled      = policy.ErrDisabled
	ErrPathTraversal = policy.ErrPathTraversal
	ErrInvalidMode   = policy.ErrInvalidMode

	ErrFUSEUnsupported = fusefs.ErrFUSEUnsupported
)

const (
	OpRead            = policy.OpRead
	OpLookup          = policy.OpLookup
	OpReaddir         = policy.OpReaddir
	OpStat            = policy.OpStat
	OpWrite           = policy.OpWrite
	OpCreate          = policy.OpCreate
	OpMkdir           = policy.OpMkdir
	OpSetattr         = policy.OpSetattr
	OpTruncate        = policy.OpTruncate
	OpOverwrite       = policy.OpOverwrite
	OpRename          = policy.OpRename
	OpRenameOverwrite = policy.OpRenameOverwrite
	OpUnlink          = policy.OpUnlink
	OpRmdir           = policy.OpRmdir
	OpLink            = policy.OpLink
	OpSymlink         = policy.OpSymlink
	OpMknod           = policy.OpMknod
)

// NewPolicyEngine constructs a portable fsguard PolicyEngine.
func NewPolicyEngine(cfg Config) (*PolicyEngine, error) {
	return policy.NewPolicyEngine(cfg)
}

// NormalizeRelPath validates and canonicalizes a share-relative path.
func NormalizeRelPath(raw string) (string, error) {
	return policy.NormalizeRelPath(raw)
}

// FUSEServer wraps a mounted Linux FUSE filesystem backed by PolicyEngine.
type FUSEServer struct {
	inner *fusefs.Server
}

// MountFUSE mounts a Linux FUSE filesystem backed by sourceDir onto mountPoint
// enforcing engine. On non-Linux hosts it returns ErrFUSEUnsupported.
func MountFUSE(sourceDir, mountPoint string, engine *PolicyEngine, debug bool) (*FUSEServer, error) {
	srv, err := fusefs.Mount(sourceDir, mountPoint, engine, debug)
	if err != nil {
		return nil, err
	}
	return &FUSEServer{inner: srv}, nil
}

// Engine returns the PolicyEngine attached to this FUSE mount.
func (s *FUSEServer) Engine() *PolicyEngine {
	if s == nil || s.inner == nil {
		return nil
	}
	return s.inner.Engine()
}

// Wait blocks until the FUSE filesystem is unmounted.
func (s *FUSEServer) Wait() {
	if s != nil && s.inner != nil {
		s.inner.Wait()
	}
}

// Unmount unmounts the FUSE filesystem cleanly.
func (s *FUSEServer) Unmount() error {
	if s == nil || s.inner == nil {
		return nil
	}
	return s.inner.Unmount()
}

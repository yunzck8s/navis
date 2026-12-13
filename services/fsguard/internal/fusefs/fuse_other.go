//go:build !linux

// Package fusefs provides a non-Linux stub so fsguard compiles and unit-tests
// cleanly on Windows and macOS while cross-compiling the real FUSE mount on Linux.
package fusefs

import (
	"errors"

	"github.com/yunzck8s/navis/services/fsguard/pkg/policy"
)

// ErrFUSEUnsupported is returned when attempting to mount FUSE on a non-Linux host.
var ErrFUSEUnsupported = errors.New("fusefs: Linux FUSE is only supported on Linux")

// Server is a non-Linux stub matching the Linux fusefs.Server surface.
type Server struct {
	engine *policy.PolicyEngine
}

// Mount returns ErrFUSEUnsupported on non-Linux hosts.
func Mount(sourceDir, mountPoint string, engine *policy.PolicyEngine, debug bool) (*Server, error) {
	return nil, ErrFUSEUnsupported
}

// Engine returns the attached PolicyEngine, if any.
func (s *Server) Engine() *policy.PolicyEngine {
	if s == nil {
		return nil
	}
	return s.engine
}

// Wait is a no-op on non-Linux hosts.
func (s *Server) Wait() {}

// Unmount is a no-op on non-Linux hosts.
func (s *Server) Unmount() error { return nil }

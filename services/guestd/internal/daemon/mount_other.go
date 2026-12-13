//go:build !linux

package daemon

import "context"

// noopMounter allows guestd to run cross-platform integration tests on non-Linux
// hosts while still exercising the full fsguard.PolicyEngine lifecycle.
type noopMounter struct{}

func newDefaultMounter() Mounter {
	return noopMounter{}
}

func (noopMounter) Mount(_ context.Context, _ MountRequest) error {
	return nil
}

func (noopMounter) Unmount(_ context.Context, _, _ string) error {
	return nil
}

//go:build !linux

package daemon

import "context"

type noopCACertUpdater struct{}

func newDefaultCACertUpdater() CACertUpdater {
	return noopCACertUpdater{}
}

func (noopCACertUpdater) Update(_ context.Context, _ string) error {
	return nil
}

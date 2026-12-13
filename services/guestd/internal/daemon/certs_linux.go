//go:build linux

package daemon

import (
	"context"
	"fmt"
	"os/exec"
)

type linuxCACertUpdater struct{}

func newDefaultCACertUpdater() CACertUpdater {
	return linuxCACertUpdater{}
}

func (linuxCACertUpdater) Update(ctx context.Context, _ string) error {
	bin, err := exec.LookPath("update-ca-certificates")
	if err != nil {
		// Minimal initramfs images may not ship update-ca-certificates; certs are
		// still persisted in caDir for SSL_CERT_DIR consumers.
		return nil
	}
	cmd := exec.CommandContext(ctx, bin)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("update-ca-certificates failed: %w (%s)", err, string(out))
	}
	return nil
}

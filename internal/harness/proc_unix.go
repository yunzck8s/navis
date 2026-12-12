//go:build !windows

package harness

import (
	"os/exec"
	"syscall"
)

// prepareCmd puts the harness in its own process group so cancellation
// kills the CLI and any children it spawned.
func prepareCmd(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
}

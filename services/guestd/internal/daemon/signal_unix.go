//go:build !windows

package daemon

import (
	"fmt"
	"os"
	"os/exec"
	"strings"
	"syscall"

	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

func signalProcess(p *os.Process, signalName string) error {
	if p == nil {
		return os.ErrProcessDone
	}
	sig, err := parseSignalName(signalName)
	if err != nil {
		return &vmproto.RPCError{
			Code:    vmproto.ErrCodeInvalidParams,
			Message: err.Error(),
		}
	}
	return p.Signal(sig)
}

func parseSignalName(name string) (syscall.Signal, error) {
	norm := strings.ToUpper(strings.TrimSpace(name))
	if norm == "" || norm == "SIGTERM" || norm == "TERM" {
		return syscall.SIGTERM, nil
	}
	switch norm {
	case "SIGKILL", "KILL":
		return syscall.SIGKILL, nil
	case "SIGINT", "INT":
		return syscall.SIGINT, nil
	case "SIGHUP", "HUP":
		return syscall.SIGHUP, nil
	case "SIGQUIT", "QUIT":
		return syscall.SIGQUIT, nil
	case "SIGUSR1", "USR1":
		return syscall.SIGUSR1, nil
	case "SIGUSR2", "USR2":
		return syscall.SIGUSR2, nil
	default:
		return 0, fmt.Errorf("kill: unsupported signal %q", name)
	}
}

func exitSignalName(exitErr *exec.ExitError) string {
	if exitErr == nil || exitErr.ProcessState == nil {
		return ""
	}
	ws, ok := exitErr.ProcessState.Sys().(syscall.WaitStatus)
	if !ok || !ws.Signaled() {
		return ""
	}
	return ws.Signal().String()
}

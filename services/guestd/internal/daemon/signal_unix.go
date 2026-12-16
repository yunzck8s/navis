//go:build !windows

package daemon

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"syscall"

	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

func configureProcessGroup(cmd *exec.Cmd) {
	if cmd == nil {
		return
	}
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.Setpgid = true
}

func signalProcess(p *os.Process, signalName string) error {
	if p == nil || p.Pid <= 0 {
		return os.ErrProcessDone
	}
	sig, err := parseSignalName(signalName)
	if err != nil {
		return &vmproto.RPCError{
			Code:    vmproto.ErrCodeInvalidParams,
			Message: err.Error(),
		}
	}
	if err := syscall.Kill(-p.Pid, sig); err != nil {
		if errors.Is(err, syscall.ESRCH) {
			if sigErr := p.Signal(sig); sigErr != nil {
				if errors.Is(sigErr, syscall.ESRCH) {
					return os.ErrProcessDone
				}
				return sigErr
			}
			return nil
		}
		return err
	}
	return nil
}

func forceKillProcessGroup(p *os.Process) error {
	if p == nil || p.Pid <= 0 {
		return os.ErrProcessDone
	}
	if err := syscall.Kill(-p.Pid, syscall.SIGKILL); err != nil {
		if errors.Is(err, syscall.ESRCH) {
			if killErr := p.Kill(); killErr != nil && !errors.Is(killErr, os.ErrProcessDone) {
				return killErr
			}
			return os.ErrProcessDone
		}
		return err
	}
	return nil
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

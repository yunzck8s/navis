//go:build windows

package daemon

import (
	"fmt"
	"os"
	"os/exec"
	"strings"

	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

func signalProcess(p *os.Process, signalName string) error {
	if p == nil {
		return os.ErrProcessDone
	}
	norm := strings.ToUpper(strings.TrimSpace(signalName))
	switch norm {
	case "", "SIGTERM", "TERM", "SIGKILL", "KILL", "SIGINT", "INT", "SIGHUP", "HUP", "SIGQUIT", "QUIT":
		return p.Kill()
	default:
		return &vmproto.RPCError{
			Code:    vmproto.ErrCodeInvalidParams,
			Message: fmt.Sprintf("kill: unsupported signal %q", signalName),
		}
	}
}

func exitSignalName(_ *exec.ExitError) string {
	return ""
}

//go:build windows

package dialer

import (
	"io"
	"net"
	"os"
	"strings"
	"time"

	"github.com/Microsoft/go-winio"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
)

const defaultWindowsOpenSSHPipe = `\\.\pipe\openssh-ssh-agent`

func dialSSHAgent() (agent.ExtendedAgent, io.Closer, error) {
	timeout := 2 * time.Second
	if custom := strings.TrimSpace(os.Getenv("SSH_AUTH_SOCK")); custom != "" {
		if strings.HasPrefix(custom, `\\.\pipe\`) {
			if conn, err := winio.DialPipe(custom, &timeout); err == nil {
				return agent.NewClient(conn), conn, nil
			}
		} else if conn, err := net.DialTimeout("unix", custom, timeout); err == nil {
			return agent.NewClient(conn), conn, nil
		}
	}
	conn, err := winio.DialPipe(defaultWindowsOpenSSHPipe, &timeout)
	if err != nil {
		return nil, nil, err
	}
	return agent.NewClient(conn), conn, nil
}

func forwardAgentToClient(client *ssh.Client) (io.Closer, error) {
	ag, closer, err := dialSSHAgent()
	if err != nil {
		return nil, err
	}
	if err := agent.ForwardToAgent(client, ag); err != nil {
		_ = closer.Close()
		return nil, err
	}
	return closer, nil
}

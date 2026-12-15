//go:build !windows

package dialer

import (
	"errors"
	"io"
	"net"
	"os"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/agent"
)

func dialSSHAgent() (agent.ExtendedAgent, io.Closer, error) {
	sock := strings.TrimSpace(os.Getenv("SSH_AUTH_SOCK"))
	if sock == "" {
		return nil, nil, errors.New("SSH_AUTH_SOCK is not set")
	}
	conn, err := net.DialTimeout("unix", sock, 2*time.Second)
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

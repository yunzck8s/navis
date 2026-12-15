package monitor

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/dialer"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
)

// ConnAcquirer is the minimal interface SSHProbeRunner needs from dialer.HostConnectionManager.
type ConnAcquirer interface {
	Acquire(ctx context.Context, hostID string) (*dialer.ManagedConn, func(), error)
}

// SSHProbeRunner executes read-only XTMON/1 scripts over SSH exec stdin pipes.
type SSHProbeRunner struct {
	acquirer ConnAcquirer
	timeout  time.Duration
}

// NewSSHProbeRunner constructs a live SSH exec ProbeRunner.
func NewSSHProbeRunner(acquirer ConnAcquirer) *SSHProbeRunner {
	return &SSHProbeRunner{acquirer: acquirer, timeout: 15 * time.Second}
}

type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// RunProbe runs cmd with stdinScript piped to stdin on hostID without creating any remote files.
func (r *SSHProbeRunner) RunProbe(ctx context.Context, hostID, cmd, stdinScript string) (string, error) {
	if r.acquirer == nil {
		return "", types.NewError(types.ErrCodeDaemonDisconnected, "SSH connection manager not configured")
	}
	mc, release, err := r.acquirer.Acquire(ctx, hostID)
	if err != nil {
		return "", err
	}
	defer release()

	execCtx, cancel := context.WithTimeout(ctx, r.timeout)
	defer cancel()

	sess, err := mc.Client.NewSession()
	if err != nil {
		low := strings.ToLower(err.Error())
		if strings.Contains(low, "prohibited") || strings.Contains(low, "rejected") {
			return "", types.WrapError(types.ErrCodeExecRejected, "remote host rejected auxiliary SSH exec channel", err)
		}
		return "", types.WrapError(types.ErrCodeUnreachable, "open SSH monitor exec session", err)
	}
	defer sess.Close()

	var stdout, stderr syncBuffer
	sess.Stdout = &stdout
	sess.Stderr = &stderr
	if stdinScript != "" {
		sess.Stdin = strings.NewReader(stdinScript)
	}

	done := make(chan error, 1)
	go func() { done <- sess.Run(cmd) }()

	select {
	case err := <-done:
		if err != nil {
			errText := strings.TrimSpace(stderr.String())
			low := strings.ToLower(err.Error() + " " + errText)
			if strings.Contains(low, "exec request failed") || strings.Contains(low, "not allowed") || strings.Contains(low, "prohibited") {
				return "", types.WrapError(types.ErrCodeExecRejected, "SSH exec disabled on target host", err)
			}
			if errText != "" {
				return stdout.String(), fmt.Errorf("%w: %s", err, errText)
			}
			return stdout.String(), err
		}
		return stdout.String(), nil
	case <-execCtx.Done():
		_ = sess.Signal(ssh.SIGKILL)
		_ = sess.Close()
		return "", types.NewError(types.ErrCodeTimeout, "monitor probe timed out")
	}
}

// IsExecRejectedErr reports whether err indicates the remote host disabled exec channels.
func IsExecRejectedErr(err error) bool {
	var se *types.SshError
	return errors.As(err, &se) && se.Code == types.ErrCodeExecRejected
}

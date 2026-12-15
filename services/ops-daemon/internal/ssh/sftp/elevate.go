package sftp

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"

	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/types"
	"github.com/yunzck8s/navis/services/ops-daemon/internal/ssh/vault"
)

// StandardSftpServerPaths lists the 9 canonical sftp-server binary paths probed
// in order during sudo root SFTP elevation (§3.5).
var StandardSftpServerPaths = []string{
	"/usr/lib/openssh/sftp-server",
	"/usr/libexec/openssh/sftp-server",
	"/usr/lib/sftp-server",
	"/usr/libexec/sftp-server",
	"/usr/lib64/misc/sftp-server",
	"/usr/lib/ssh/sftp-server",
	"/usr/local/libexec/sftp-server",
	"/opt/homebrew/libexec/sftp-server",
	"sftp-server",
}

// SetPrivilege enables or disables sudo sftp-server root elevation for hostID.
// When enabling, it probes the 9 standard sftp-server paths, launches
// `sudo -S -p "" <serverPath>`, empirically verifies UID == 0 before switching
// generation, and immediately zeroizes password buffers on error or disable.
func (p *Pool) SetPrivilege(ctx context.Context, hostID string, elevated bool, sudoPassword string) (PrivilegeStatus, error) {
	pwdBuf := []byte(sudoPassword)
	defer vault.Zeroize(pwdBuf)

	if !elevated {
		p.mu.Lock()
		b := p.getBucketLocked(hostID)
		b.elevation.elevated = false
		b.elevation.generation++
		b.elevation.sftpServerPath = ""
		if b.elevation.sudoPassword != nil {
			vault.Zeroize(b.elevation.sudoPassword)
			b.elevation.sudoPassword = nil
		}
		retired := append([]*pooledEntry(nil), b.idle...)
		b.idle = nil
		gen := b.elevation.generation
		p.mu.Unlock()

		for _, e := range retired {
			e.close()
		}
		return PrivilegeStatus{
			HostID:     hostID,
			Elevated:   false,
			Generation: gen,
		}, nil
	}

	if p.acquirer == nil {
		return PrivilegeStatus{}, types.NewError(types.ErrCodeDaemonDisconnected, "SSH connection manager not configured")
	}

	mc, releaseSSH, err := p.acquirer.Acquire(ctx, hostID)
	if err != nil {
		return PrivilegeStatus{}, err
	}

	serverPath, err := probeSftpServerPath(ctx, mc.Client)
	if err != nil {
		releaseSSH()
		return PrivilegeStatus{}, err
	}

	sc, sshSess, err := openSudoSftpClient(mc.Client, serverPath, pwdBuf)
	if err != nil {
		releaseSSH()
		return PrivilegeStatus{}, err
	}

	verifiedUID, err := proveSftpRunsAsRoot(sc, mc.Client, pwdBuf)
	if err != nil || verifiedUID != 0 {
		_ = sc.Close()
		_ = sshSess.Close()
		releaseSSH()
		if err != nil {
			return PrivilegeStatus{}, err
		}
		return PrivilegeStatus{}, types.NewError(types.ErrCodeSudoDenied, fmt.Sprintf("sudo sftp-server did not attain UID 0 (got UID %d)", verifiedUID))
	}

	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		_ = sc.Close()
		_ = sshSess.Close()
		releaseSSH()
		return PrivilegeStatus{}, types.NewError(types.ErrCodeDaemonDisconnected, "SFTP pool is closed")
	}
	b := p.getBucketLocked(hostID)
	if b.elevation.sudoPassword != nil {
		vault.Zeroize(b.elevation.sudoPassword)
	}
	if len(pwdBuf) > 0 {
		b.elevation.sudoPassword = make([]byte, len(pwdBuf))
		copy(b.elevation.sudoPassword, pwdBuf)
	} else {
		b.elevation.sudoPassword = nil
	}
	b.elevation.elevated = true
	b.elevation.generation++
	b.elevation.sftpServerPath = serverPath
	b.elevation.verifiedUID = 0
	gen := b.elevation.generation

	retired := append([]*pooledEntry(nil), b.idle...)
	b.idle = []*pooledEntry{{
		client:     sc,
		sshSess:    sshSess,
		releaseSSH: releaseSSH,
		generation: gen,
		elevated:   true,
		lastUsed:   time.Now(),
	}}
	p.mu.Unlock()

	for _, e := range retired {
		e.close()
	}

	uid := 0
	return PrivilegeStatus{
		HostID:         hostID,
		Elevated:       true,
		VerifiedUID:    &uid,
		Generation:     gen,
		SftpServerPath: serverPath,
	}, nil
}

func probeSftpServerPath(ctx context.Context, client *ssh.Client) (string, error) {
	quoted := make([]string, 0, len(StandardSftpServerPaths))
	for _, p := range StandardSftpServerPaths {
		quoted = append(quoted, shellQuote(p))
	}
	cmd := fmt.Sprintf(
		`/bin/sh -c 'for p in %s; do if [ -x "$p" ]; then printf "%%s\n" "$p"; exit 0; fi; if command -v "$p" >/dev/null 2>&1; then command -v "$p"; exit 0; fi; done; exit 1'`,
		strings.Join(quoted, " "),
	)
	out, err := execSSHCommand(ctx, client, cmd, nil, 10*time.Second)
	if err != nil {
		return "", types.WrapError(types.ErrCodeSftpUnavailable, "unable to locate sftp-server binary on remote host", err)
	}
	found := strings.TrimSpace(out)
	if found == "" {
		return "", types.NewError(types.ErrCodeSftpUnavailable, "sftp-server binary not found in standard paths")
	}
	return found, nil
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

func openSudoSftpClient(client *ssh.Client, serverPath string, sudoPassword []byte) (*sftp.Client, *ssh.Session, error) {
	sess, err := client.NewSession()
	if err != nil {
		return nil, nil, types.WrapError(types.ErrCodeUnreachable, "open SSH exec session for sudo sftp-server", err)
	}

	stdin, err := sess.StdinPipe()
	if err != nil {
		_ = sess.Close()
		return nil, nil, types.WrapError(types.ErrCodeInternal, "open sudo sftp stdin", err)
	}
	stdout, err := sess.StdoutPipe()
	if err != nil {
		_ = sess.Close()
		return nil, nil, types.WrapError(types.ErrCodeInternal, "open sudo sftp stdout", err)
	}

	var stderrBuf syncBuffer
	sess.Stderr = &stderrBuf

	cmd := fmt.Sprintf("sudo -S -p '' %s", shellQuote(serverPath))
	if err := sess.Start(cmd); err != nil {
		_ = sess.Close()
		return nil, nil, types.WrapError(types.ErrCodeSudoDenied, "start sudo sftp-server", err)
	}

	if len(sudoPassword) > 0 {
		line := make([]byte, len(sudoPassword)+1)
		copy(line, sudoPassword)
		line[len(sudoPassword)] = '\n'
		_, wErr := stdin.Write(line)
		vault.Zeroize(line)
		if wErr != nil {
			_ = sess.Close()
			return nil, nil, types.WrapError(types.ErrCodeSudoDenied, "send sudo password", wErr)
		}
	}

	sc, err := sftp.NewClientPipe(stdout, stdin)
	if err != nil {
		_ = sess.Close()
		_ = sess.Wait()
		errMsg := strings.TrimSpace(stderrBuf.String())
		if errMsg != "" {
			return nil, nil, types.NewError(types.ErrCodeSudoDenied, "sudo sftp-server handshake failed: "+errMsg)
		}
		return nil, nil, types.WrapError(types.ErrCodeSudoDenied, "sudo sftp-server handshake failed", err)
	}
	return sc, sess, nil
}

// proveSftpRunsAsRoot empirically verifies the elevated SFTP channel runs with UID == 0
// by inspecting /proc/self/status Uid or creating/statting a temporary probe file.
func proveSftpRunsAsRoot(sc *sftp.Client, _ *ssh.Client, _ []byte) (int, error) {
	// Method 1: Read /proc/self/status over the SFTP channel itself.
	if f, err := sc.Open("/proc/self/status"); err == nil {
		data, rErr := io.ReadAll(io.LimitReader(f, 32*1024))
		_ = f.Close()
		if rErr == nil {
			if uid, ok := parseProcStatusEffectiveUID(string(data)); ok {
				return uid, nil
			}
		}
	}

	// Method 2: Create a temporary probe file in /tmp over the SFTP channel and inspect its owner UID.
	var randBytes [6]byte
	_, _ = rand.Read(randBytes[:])
	probePath := path.Join("/tmp", ".navis-uid-probe-"+hex.EncodeToString(randBytes[:]))
	f, err := sc.Create(probePath)
	if err != nil {
		return -1, types.WrapError(types.ErrCodeSudoDenied, "failed to verify root UID on elevated SFTP channel", err)
	}
	_ = f.Close()
	defer func() { _ = sc.Remove(probePath) }()

	info, err := sc.Lstat(probePath)
	if err != nil {
		return -1, types.WrapError(types.ErrCodeSudoDenied, "failed to stat UID probe file", err)
	}
	if st, ok := info.Sys().(*sftp.FileStat); ok && st != nil {
		return int(st.UID), nil
	}
	return -1, types.NewError(types.ErrCodeSudoDenied, "remote SFTP server did not expose UID metadata for root proof")
}

func parseProcStatusEffectiveUID(content string) (int, bool) {
	for _, line := range strings.Split(content, "\n") {
		if strings.HasPrefix(line, "Uid:") {
			fields := strings.Fields(strings.TrimPrefix(line, "Uid:"))
			if len(fields) >= 2 {
				if euid, err := strconv.Atoi(fields[1]); err == nil {
					return euid, true
				}
			}
			if len(fields) >= 1 {
				if ruid, err := strconv.Atoi(fields[0]); err == nil {
					return ruid, true
				}
			}
		}
	}
	return -1, false
}

func execSSHCommand(ctx context.Context, client *ssh.Client, cmd string, stdinData []byte, timeout time.Duration) (string, error) {
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	execCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	sess, err := client.NewSession()
	if err != nil {
		return "", types.WrapError(types.ErrCodeUnreachable, "open SSH exec session", err)
	}
	defer sess.Close()

	var stdout, stderr syncBuffer
	sess.Stdout = &stdout
	sess.Stderr = &stderr
	if len(stdinData) > 0 {
		sess.Stdin = bytes.NewReader(stdinData)
	}

	done := make(chan error, 1)
	go func() {
		done <- sess.Run(cmd)
	}()

	select {
	case err := <-done:
		if err != nil {
			errText := strings.TrimSpace(stderr.String())
			if errText != "" {
				return stdout.String(), fmt.Errorf("%w: %s", err, errText)
			}
			return stdout.String(), err
		}
		return stdout.String(), nil
	case <-execCtx.Done():
		_ = sess.Signal(ssh.SIGKILL)
		_ = sess.Close()
		return stdout.String(), types.NewError(types.ErrCodeTimeout, "remote command timed out")
	}
}

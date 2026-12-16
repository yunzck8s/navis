package daemon

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

const (
	defaultExecTimeoutMs      = 30_000
	maxExecTimeoutMs          = 300_000
	defaultExecMaxOutputBytes = 256 * 1024      // 256 KiB
	maxExecMaxOutputBytes     = 4 * 1024 * 1024 // 4 MiB
	execWaitDelay             = 500 * time.Millisecond
)

type outputBudget struct {
	mu        sync.Mutex
	remaining int
	truncated bool
}

func newOutputBudget(limit int) *outputBudget {
	return &outputBudget{remaining: limit}
}

func (b *outputBudget) isTruncated() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.truncated
}

type limitedStreamBuffer struct {
	budget *outputBudget
	buf    bytes.Buffer
}

func (w *limitedStreamBuffer) Write(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	w.budget.mu.Lock()
	defer w.budget.mu.Unlock()

	if w.budget.remaining <= 0 {
		w.budget.truncated = true
		return len(p), nil
	}
	if len(p) <= w.budget.remaining {
		_, _ = w.buf.Write(p)
		w.budget.remaining -= len(p)
		return len(p), nil
	}
	_, _ = w.buf.Write(p[:w.budget.remaining])
	w.budget.remaining = 0
	w.budget.truncated = true
	return len(p), nil
}

func (w *limitedStreamBuffer) String() string {
	w.budget.mu.Lock()
	defer w.budget.mu.Unlock()
	return strings.ToValidUTF8(w.buf.String(), "\uFFFD")
}

func (d *Daemon) handleExec(ctx context.Context, raw json.RawMessage) (any, error) {
	var params vmproto.ExecParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, invalidParamsErr(fmt.Sprintf("decode exec params: %v", err))
	}
	if strings.TrimSpace(params.Command) == "" {
		return nil, invalidParamsErr("exec: command is required")
	}

	// Enforce that exec working directory strictly resides inside /sessions/
	// (and never /run/navis/9p or /mnt/host).
	rawCwd := strings.TrimSpace(params.Cwd)
	if rawCwd == "" {
		rawCwd = d.sessionsRoot
	}
	cwd, err := d.resolveSessionPath(rawCwd)
	if err != nil {
		return nil, MapFSError("exec", err, false)
	}
	fi, err := os.Stat(cwd)
	if err != nil {
		return nil, MapFSError("exec", err, false)
	}
	if !fi.IsDir() {
		return nil, invalidParamsErr(fmt.Sprintf("exec: cwd %q is not a directory", params.Cwd))
	}

	var stdinBytes []byte
	if params.Stdin != "" {
		enc := strings.ToLower(strings.TrimSpace(params.StdinEncoding))
		switch enc {
		case "", "utf8", "utf-8":
			stdinBytes = []byte(params.Stdin)
		case "base64":
			decoded, err := base64.StdEncoding.DecodeString(params.Stdin)
			if err != nil {
				return nil, invalidParamsErr(fmt.Sprintf("exec invalid base64 stdin: %v", err))
			}
			stdinBytes = decoded
		default:
			return nil, invalidParamsErr(fmt.Sprintf("exec unsupported stdinEncoding %q", params.StdinEncoding))
		}
	}

	timeoutMs := params.TimeoutMs
	if timeoutMs <= 0 {
		timeoutMs = defaultExecTimeoutMs
	}
	if timeoutMs > maxExecTimeoutMs {
		timeoutMs = maxExecTimeoutMs
	}

	maxOut := params.MaxOutputBytes
	if maxOut <= 0 {
		maxOut = defaultExecMaxOutputBytes
	}
	if maxOut > maxExecMaxOutputBytes {
		maxOut = maxExecMaxOutputBytes
	}

	execCtx, cancel := context.WithTimeout(ctx, time.Duration(timeoutMs)*time.Millisecond)
	defer cancel()

	cmd := exec.CommandContext(execCtx, params.Command, params.Args...)
	configureProcessGroup(cmd)
	cmd.Dir = cwd
	cmd.Env = d.buildProcessEnv(params.Env)
	cmd.WaitDelay = execWaitDelay

	var timedOut atomic.Bool
	cmd.Cancel = func() error {
		if errors.Is(execCtx.Err(), context.DeadlineExceeded) {
			timedOut.Store(true)
		}
		return forceKillProcessGroup(cmd.Process)
	}

	if len(stdinBytes) > 0 {
		cmd.Stdin = bytes.NewReader(stdinBytes)
	}

	budget := newOutputBudget(maxOut)
	stdoutBuf := &limitedStreamBuffer{budget: budget}
	stderrBuf := &limitedStreamBuffer{budget: budget}
	cmd.Stdout = stdoutBuf
	cmd.Stderr = stderrBuf

	start := time.Now()
	if err := cmd.Start(); err != nil {
		return nil, internalErr(fmt.Sprintf("exec start %q: %v", params.Command, err))
	}

	waitErr := cmd.Wait()
	durationMs := time.Since(start).Milliseconds()

	didTimeout := timedOut.Load() || errors.Is(execCtx.Err(), context.DeadlineExceeded)

	exitCode := 0
	sigName := ""
	if waitErr != nil {
		var exitErr *exec.ExitError
		if errors.As(waitErr, &exitErr) {
			exitCode = exitErr.ExitCode()
			sigName = exitSignalName(exitErr)
		} else if errors.Is(waitErr, exec.ErrWaitDelay) && !didTimeout {
			exitCode = 0
		} else {
			exitCode = -1
		}
	}
	if didTimeout && exitCode == 0 {
		exitCode = -1
	}

	return vmproto.ExecResult{
		ExitCode:   exitCode,
		Signal:     sigName,
		Stdout:     stdoutBuf.String(),
		Stderr:     stderrBuf.String(),
		Truncated:  budget.isTruncated(),
		TimedOut:   didTimeout,
		DurationMs: durationMs,
	}, nil
}

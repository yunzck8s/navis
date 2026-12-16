package daemon

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

const defaultProcessReapDelay = 60 * time.Second

type managedProcess struct {
	id  string
	pid int
	cmd *exec.Cmd

	stdinMu     sync.Mutex
	stdin       io.WriteCloser
	stdinClosed bool

	stateMu   sync.RWMutex
	running   bool
	exitCode  *int
	doneCh    chan struct{}
	reapTimer *time.Timer
}

func (p *managedProcess) isRunning() bool {
	p.stateMu.RLock()
	defer p.stateMu.RUnlock()
	return p.running
}

func (p *managedProcess) snapshot() (running bool, pid int, exitCode *int) {
	p.stateMu.RLock()
	defer p.stateMu.RUnlock()
	var codeCopy *int
	if p.exitCode != nil {
		v := *p.exitCode
		codeCopy = &v
	}
	return p.running, p.pid, codeCopy
}

func (p *managedProcess) writeStdin(data []byte, eof bool) (int, error) {
	p.stdinMu.Lock()
	defer p.stdinMu.Unlock()

	if p.stdinClosed || p.stdin == nil {
		if len(data) == 0 && eof {
			return 0, nil
		}
		return 0, io.ErrClosedPipe
	}

	written := 0
	if len(data) > 0 {
		n, err := p.stdin.Write(data)
		written = n
		if err != nil {
			return written, err
		}
	}
	if eof {
		p.stdinClosed = true
		if err := p.stdin.Close(); err != nil {
			return written, err
		}
	}
	return written, nil
}

func (p *managedProcess) closeStdin() {
	p.stdinMu.Lock()
	if !p.stdinClosed && p.stdin != nil {
		p.stdinClosed = true
		_ = p.stdin.Close()
	}
	p.stdinMu.Unlock()
}

func (d *Daemon) handleSpawn(_ context.Context, ownerPeer *vmproto.Peer, raw json.RawMessage) (any, error) {
	var params vmproto.SpawnParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, invalidParamsErr(fmt.Sprintf("decode spawn params: %v", err))
	}
	if strings.TrimSpace(params.Command) == "" {
		return nil, invalidParamsErr("spawn: command is required")
	}

	procID := strings.TrimSpace(params.ProcessID)
	if procID == "" {
		procID = fmt.Sprintf("proc-%d", d.procSeq.Add(1))
	}

	d.procMu.RLock()
	if existing, ok := d.procs[procID]; ok && existing.isRunning() {
		d.procMu.RUnlock()
		return nil, invalidParamsErr(fmt.Sprintf("spawn: processId %q is already running", procID))
	}
	d.procMu.RUnlock()

	if params.Cwd != "" && isBlockedBackingPath(params.Cwd) {
		return nil, pathBlockedErr(fmt.Sprintf("spawn: access to host backing path %q is blocked; use /sessions/ via fsguard", params.Cwd))
	}

	cmd := exec.Command(params.Command, params.Args...)
	configureProcessGroup(cmd)
	if params.Cwd != "" {
		cmd.Dir = params.Cwd
	}
	cmd.Env = d.buildProcessEnv(params.Env)

	stdinPipe, err := cmd.StdinPipe()
	if err != nil {
		return nil, internalErr(fmt.Sprintf("spawn stdin pipe: %v", err))
	}
	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdinPipe.Close()
		return nil, internalErr(fmt.Sprintf("spawn stdout pipe: %v", err))
	}
	stderrPipe, err := cmd.StderrPipe()
	if err != nil {
		_ = stdinPipe.Close()
		_ = stdoutPipe.Close()
		return nil, internalErr(fmt.Sprintf("spawn stderr pipe: %v", err))
	}

	if err := cmd.Start(); err != nil {
		_ = stdinPipe.Close()
		return nil, internalErr(fmt.Sprintf("spawn start %q: %v", params.Command, err))
	}

	proc := &managedProcess{
		id:      procID,
		pid:     cmd.Process.Pid,
		cmd:     cmd,
		stdin:   stdinPipe,
		running: true,
		doneCh:  make(chan struct{}),
	}

	d.procMu.Lock()
	d.procs[procID] = proc
	d.procMu.Unlock()

	// Stream stdout and stderr chunks; wait for both streams to drain completely
	// BEFORE calling cmd.Wait() and emitting EventExit so output never races exit.
	var ioWG sync.WaitGroup
	ioWG.Add(2)
	go func() {
		defer ioWG.Done()
		d.streamPipe(ownerPeer, procID, vmproto.EventStdout, stdoutPipe)
	}()
	go func() {
		defer ioWG.Done()
		d.streamPipe(ownerPeer, procID, vmproto.EventStderr, stderrPipe)
	}()

	go func() {
		ioWG.Wait()
		waitErr := cmd.Wait()
		proc.closeStdin()

		exitCode := 0
		sigName := ""
		errStr := ""
		if waitErr != nil {
			var exitErr *exec.ExitError
			if errors.As(waitErr, &exitErr) {
				exitCode = exitErr.ExitCode()
				sigName = exitSignalName(exitErr)
			} else {
				exitCode = -1
				errStr = waitErr.Error()
			}
		}

		// Update process status BEFORE emitting EventExit so a client calling
		// isProcessRunning upon receiving EventExit always observes Running=false.
		proc.stateMu.Lock()
		proc.running = false
		codeVal := exitCode
		proc.exitCode = &codeVal
		proc.stateMu.Unlock()
		close(proc.doneCh)

		d.emitProcessEvent(ownerPeer, vmproto.EventExit, vmproto.ExitEvent{
			ProcessID: procID,
			ExitCode:  exitCode,
			Signal:    sigName,
			Error:     errStr,
			Timestamp: d.now().UnixMilli(),
		})

		d.scheduleProcessReap(procID, proc)
	}()

	return vmproto.SpawnResult{
		ProcessID: procID,
		PID:       proc.pid,
	}, nil
}

func (d *Daemon) streamPipe(ownerPeer *vmproto.Peer, procID, eventName string, r io.Reader) {
	buf := make([]byte, 16*1024)
	for {
		n, err := r.Read(buf)
		if n > 0 {
			chunk := buf[:n]
			encoding := "utf8"
			data := string(chunk)
			if !utf8.Valid(chunk) {
				encoding = "base64"
				data = base64.StdEncoding.EncodeToString(chunk)
			}
			d.emitProcessEvent(ownerPeer, eventName, vmproto.OutputEvent{
				ProcessID: procID,
				Data:      data,
				Encoding:  encoding,
				Timestamp: d.now().UnixMilli(),
			})
		}
		if err != nil {
			return
		}
	}
}

func (d *Daemon) emitProcessEvent(ownerPeer *vmproto.Peer, event string, payload any) {
	d.peerMu.RLock()
	peers := make([]*vmproto.Peer, 0, len(d.peers))
	ownerIncluded := false
	for p := range d.peers {
		peers = append(peers, p)
		if p == ownerPeer {
			ownerIncluded = true
		}
	}
	d.peerMu.RUnlock()

	if !ownerIncluded && ownerPeer != nil {
		peers = append(peers, ownerPeer)
	}
	for _, p := range peers {
		_ = p.Notify(event, payload)
	}
}

func (d *Daemon) handleWriteStdin(raw json.RawMessage) (any, error) {
	var params vmproto.WriteStdinParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, invalidParamsErr(fmt.Sprintf("decode writeStdin params: %v", err))
	}
	if params.ProcessID == "" {
		return nil, invalidParamsErr("writeStdin: processId is required")
	}

	d.procMu.RLock()
	proc, ok := d.procs[params.ProcessID]
	d.procMu.RUnlock()
	if !ok {
		return nil, &vmproto.RPCError{
			Code:    vmproto.ErrCodeProcessNotFound,
			Message: fmt.Sprintf("process %q not found", params.ProcessID),
		}
	}

	var payload []byte
	enc := strings.ToLower(strings.TrimSpace(params.Encoding))
	switch enc {
	case "", "utf8", "utf-8":
		payload = []byte(params.Data)
	case "base64":
		decoded, err := base64.StdEncoding.DecodeString(params.Data)
		if err != nil {
			return nil, invalidParamsErr(fmt.Sprintf("writeStdin invalid base64: %v", err))
		}
		payload = decoded
	default:
		return nil, invalidParamsErr(fmt.Sprintf("writeStdin unsupported encoding %q", params.Encoding))
	}

	n, err := proc.writeStdin(payload, params.EOF)
	if err != nil {
		return nil, internalErr(fmt.Sprintf("writeStdin %q: %v", params.ProcessID, err))
	}
	return vmproto.WriteStdinResult{Written: n}, nil
}

func (d *Daemon) handleKill(raw json.RawMessage) (any, error) {
	var params vmproto.KillParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, invalidParamsErr(fmt.Sprintf("decode kill params: %v", err))
	}
	if params.ProcessID == "" {
		return nil, invalidParamsErr("kill: processId is required")
	}

	d.procMu.RLock()
	proc, ok := d.procs[params.ProcessID]
	d.procMu.RUnlock()
	if !ok {
		return nil, &vmproto.RPCError{
			Code:    vmproto.ErrCodeProcessNotFound,
			Message: fmt.Sprintf("process %q not found", params.ProcessID),
		}
	}

	if !proc.isRunning() {
		return vmproto.KillResult{Killed: false}, nil
	}

	if err := signalProcess(proc.cmd.Process, params.Signal); err != nil {
		var rpcErr *vmproto.RPCError
		if errors.As(err, &rpcErr) {
			return nil, rpcErr
		}
		if errors.Is(err, os.ErrProcessDone) {
			return vmproto.KillResult{Killed: false}, nil
		}
		return nil, internalErr(fmt.Sprintf("kill %q: %v", params.ProcessID, err))
	}
	return vmproto.KillResult{Killed: true}, nil
}

func (d *Daemon) handleIsProcessRunning(raw json.RawMessage) (any, error) {
	var params vmproto.IsProcessRunningParams
	if err := json.Unmarshal(raw, &params); err != nil {
		return nil, invalidParamsErr(fmt.Sprintf("decode isProcessRunning params: %v", err))
	}
	if params.ProcessID == "" {
		return nil, invalidParamsErr("isProcessRunning: processId is required")
	}

	d.procMu.RLock()
	proc, ok := d.procs[params.ProcessID]
	d.procMu.RUnlock()
	if !ok {
		return vmproto.IsProcessRunningResult{Running: false}, nil
	}

	running, pid, exitCode := proc.snapshot()
	return vmproto.IsProcessRunningResult{
		Running:  running,
		PID:      pid,
		ExitCode: exitCode,
	}, nil
}

func (d *Daemon) scheduleProcessReap(procID string, proc *managedProcess) {
	if d.closed.Load() {
		return
	}
	delay := d.procReapDelay
	if delay <= 0 {
		delay = defaultProcessReapDelay
	}
	timer := time.AfterFunc(delay, func() {
		d.procMu.Lock()
		if cur, ok := d.procs[procID]; ok && cur == proc {
			delete(d.procs, procID)
		}
		d.procMu.Unlock()
	})

	proc.stateMu.Lock()
	proc.reapTimer = timer
	proc.stateMu.Unlock()

	if d.closed.Load() {
		timer.Stop()
	}
}

func (d *Daemon) killAllProcesses() {
	d.procMu.RLock()
	allProcs := make([]*managedProcess, 0, len(d.procs))
	runningProcs := make([]*managedProcess, 0, len(d.procs))
	for _, p := range d.procs {
		allProcs = append(allProcs, p)
		if p.isRunning() {
			runningProcs = append(runningProcs, p)
		}
	}
	d.procMu.RUnlock()

	for _, p := range allProcs {
		p.stateMu.Lock()
		if p.reapTimer != nil {
			p.reapTimer.Stop()
			p.reapTimer = nil
		}
		p.stateMu.Unlock()
	}

	for _, p := range runningProcs {
		p.closeStdin()
		if p.cmd != nil && p.cmd.Process != nil {
			_ = forceKillProcessGroup(p.cmd.Process)
		}
	}
	deadline := time.NewTimer(2 * time.Second)
	defer deadline.Stop()
	for _, p := range runningProcs {
		select {
		case <-p.doneCh:
		case <-deadline.C:
			return
		}
	}
}

func (d *Daemon) buildProcessEnv(overrides map[string]string) []string {
	type kv struct {
		key string
		val string
	}
	normKey := func(k string) string {
		if runtime.GOOS == "windows" {
			return strings.ToUpper(k)
		}
		return k
	}

	envMap := make(map[string]kv)
	order := make([]string, 0, len(os.Environ())+len(overrides)+6)

	set := func(k, v string) {
		nk := normKey(k)
		if _, exists := envMap[nk]; !exists {
			order = append(order, nk)
		}
		envMap[nk] = kv{key: k, val: v}
	}

	for _, entry := range os.Environ() {
		if k, v, ok := strings.Cut(entry, "="); ok {
			set(k, v)
		}
	}

	// Inject refreshed guest proxy environment before per-spawn overrides.
	proxy := d.ProxyConfig()
	if proxy.HTTPProxy != "" {
		set("HTTP_PROXY", proxy.HTTPProxy)
		set("http_proxy", proxy.HTTPProxy)
	}
	if proxy.HTTPSProxy != "" {
		set("HTTPS_PROXY", proxy.HTTPSProxy)
		set("https_proxy", proxy.HTTPSProxy)
	}
	if proxy.NoProxy != "" {
		set("NO_PROXY", proxy.NoProxy)
		set("no_proxy", proxy.NoProxy)
	}

	for k, v := range overrides {
		set(k, v)
	}

	out := make([]string, 0, len(order))
	for _, nk := range order {
		pair := envMap[nk]
		out = append(out, pair.key+"="+pair.val)
	}
	return out
}

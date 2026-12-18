package daemon_test

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/yunzck8s/navis/services/fsguard"
	"github.com/yunzck8s/navis/services/guestd/internal/daemon"
	"github.com/yunzck8s/navis/services/guestd/internal/transport"
	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

// TestHelperProcess is invoked as a real child OS subprocess by integration tests
// (standard Go os/exec test helper pattern; works identically on Windows & Linux).
func TestHelperProcess(t *testing.T) {
	if os.Getenv("GO_WANT_HELPER_PROCESS") != "1" {
		return
	}
	defer os.Exit(0)

	args := os.Args
	idx := -1
	for i, a := range args {
		if a == "--" {
			idx = i + 1
			break
		}
	}
	if idx < 0 || idx >= len(args) {
		os.Exit(2)
	}
	mode := args[idx]
	switch mode {
	case "echo-stdin":
		fmt.Fprint(os.Stdout, "READY\n")
		fmt.Fprint(os.Stderr, "stderr-ready\n")
		data, err := io.ReadAll(os.Stdin)
		if err != nil {
			fmt.Fprintf(os.Stderr, "stdin err: %v\n", err)
			os.Exit(3)
		}
		fmt.Fprintf(os.Stdout, "STDIN:%s", string(data))
		fmt.Fprint(os.Stderr, "STDERR_DONE\n")
		os.Exit(0)
	case "env-cwd":
		wd, _ := os.Getwd()
		fmt.Fprintf(os.Stdout, "HTTP=%s|CUSTOM=%s|CWD=%s\n",
			os.Getenv("HTTP_PROXY"),
			os.Getenv("NAVIS_TEST_VAR"),
			wd,
		)
		os.Exit(0)
	case "sleep":
		fmt.Fprint(os.Stdout, "STARTED\n")
		time.Sleep(30 * time.Second)
		os.Exit(0)
	case "exit-code":
		code := 1
		if idx+1 < len(args) {
			if n, err := strconv.Atoi(args[idx+1]); err == nil {
				code = n
			}
		}
		fmt.Fprint(os.Stdout, "bye-stdout\n")
		fmt.Fprint(os.Stderr, "bye-stderr\n")
		os.Exit(code)
	case "flood":
		count := 200
		if idx+1 < len(args) {
			if n, err := strconv.Atoi(args[idx+1]); err == nil && n > 0 {
				count = n
			}
		}
		line := strings.Repeat("A", 64) + "\n"
		errLine := strings.Repeat("E", 32) + "\n"
		for i := 0; i < count; i++ {
			fmt.Fprint(os.Stdout, line)
			fmt.Fprint(os.Stderr, errLine)
		}
		os.Exit(0)
	default:
		os.Exit(2)
	}
}

func helperSpawnParams(procID string, helperArgs ...string) vmproto.SpawnParams {
	exe, err := os.Executable()
	if err != nil {
		panic(err)
	}
	args := append([]string{"-test.run=^TestHelperProcess$", "--"}, helperArgs...)
	return vmproto.SpawnParams{
		ProcessID: procID,
		Command:   exe,
		Args:      args,
		Env: map[string]string{
			"GO_WANT_HELPER_PROCESS": "1",
		},
	}
}

type recordedEvent struct {
	name   string
	params json.RawMessage
}

type testHarness struct {
	daemon *daemon.Daemon
	client *vmproto.Peer
	events chan recordedEvent
	cancel context.CancelFunc
}

func startTestHarness(t *testing.T, cfg daemon.Config) *testHarness {
	t.Helper()

	ln, err := transport.Listen(transport.Config{ListenTCP: "127.0.0.1:0"})
	if err != nil {
		t.Fatalf("transport.Listen: %v", err)
	}

	d := daemon.New(cfg)
	ctx, cancel := context.WithCancel(context.Background())

	srvDone := make(chan struct{})
	go func() {
		defer close(srvDone)
		_ = d.ServeListener(ctx, ln)
	}()

	conn, err := net.DialTimeout("tcp", ln.Addr().String(), 3*time.Second)
	if err != nil {
		cancel()
		_ = ln.Close()
		t.Fatalf("dial guestd tcp: %v", err)
	}

	evCh := make(chan recordedEvent, 128)
	client := vmproto.NewPeer(conn, nil, func(event string, params json.RawMessage) {
		copied := append(json.RawMessage(nil), params...)
		evCh <- recordedEvent{name: event, params: copied}
	})
	cliDone := make(chan struct{})
	go func() {
		defer close(cliDone)
		_ = client.Serve(ctx)
	}()

	t.Cleanup(func() {
		cancel()
		_ = client.Close()
		_ = ln.Close()
		_ = d.Close()
		<-cliDone
		<-srvDone
	})

	return &testHarness{
		daemon: d,
		client: client,
		events: evCh,
		cancel: cancel,
	}
}

func TestStatusDiagnosticsAndProxyRefresh(t *testing.T) {
	h := startTestHarness(t, daemon.Config{
		CADir:     t.TempDir(),
		MountRoot: "/mnt",
	})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var connRes vmproto.IsGuestConnectedResult
	if err := h.client.Call(ctx, vmproto.MethodIsGuestConnected, nil, &connRes); err != nil {
		t.Fatalf("isGuestConnected: %v", err)
	}
	if !connRes.Connected || connRes.State != vmproto.VMStateRunning {
		t.Fatalf("unexpected isGuestConnected: %+v", connRes)
	}

	var runRes vmproto.IsRunningResult
	if err := h.client.Call(ctx, vmproto.MethodIsRunning, nil, &runRes); err != nil {
		t.Fatalf("isRunning: %v", err)
	}
	if !runRes.Running || runRes.State != vmproto.VMStateRunning {
		t.Fatalf("unexpected isRunning: %+v", runRes)
	}

	// Unknown method returns JSON-RPC MethodNotFound.
	var dummy any
	err := h.client.Call(ctx, "doesNotExist", nil, &dummy)
	var rpcErr *vmproto.RPCError
	if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodeMethodNotFound {
		t.Fatalf("unknown method err = %v, want ErrCodeMethodNotFound", err)
	}

	// Refresh proxy and verify spawned process inherits HTTP_PROXY + custom env + cwd.
	var proxyRes vmproto.RefreshProxyResult
	if err := h.client.Call(ctx, vmproto.MethodRefreshProxy, vmproto.RefreshProxyParams{
		HTTPProxy:  "http://192.168.127.254:3128",
		HTTPSProxy: "http://192.168.127.254:3128",
		NoProxy:    "localhost,127.0.0.1",
	}, &proxyRes); err != nil {
		t.Fatalf("refreshProxy: %v", err)
	}
	if !proxyRes.Applied {
		t.Fatal("expected refreshProxy.Applied = true")
	}

	workDir := t.TempDir()
	sp := helperSpawnParams("env-check", "env-cwd")
	sp.Cwd = workDir
	sp.Env["NAVIS_TEST_VAR"] = "cowork-ok"

	var spawnRes vmproto.SpawnResult
	if err := h.client.Call(ctx, vmproto.MethodSpawn, sp, &spawnRes); err != nil {
		t.Fatalf("spawn env-cwd: %v", err)
	}

	var stdoutBuf strings.Builder
	exited := false
	for !exited {
		select {
		case ev := <-h.events:
			switch ev.name {
			case vmproto.EventStdout:
				var out vmproto.OutputEvent
				_ = json.Unmarshal(ev.params, &out)
				stdoutBuf.WriteString(out.Data)
			case vmproto.EventExit:
				var ex vmproto.ExitEvent
				_ = json.Unmarshal(ev.params, &ex)
				if ex.ExitCode != 0 {
					t.Fatalf("env-cwd exit code = %d, want 0", ex.ExitCode)
				}
				exited = true
			}
		case <-ctx.Done():
			t.Fatal("timed out waiting for env-cwd output and exit")
		}
	}

	gotOut := strings.TrimSpace(stdoutBuf.String())
	if !strings.Contains(gotOut, "HTTP=http://192.168.127.254:3128") {
		t.Errorf("expected inherited HTTP_PROXY in output, got %q", gotOut)
	}
	if !strings.Contains(gotOut, "CUSTOM=cowork-ok") {
		t.Errorf("expected custom env var in output, got %q", gotOut)
	}
	// Compare directory identities across short names and symlink aliases.
	_, cwd, ok := strings.Cut(gotOut, "|CWD=")
	if !ok || !filepath.IsAbs(cwd) {
		t.Fatalf("expected absolute cwd in output, got %q", gotOut)
	}
	wantWD, err := os.Stat(workDir)
	if err != nil {
		t.Fatal(err)
	}
	gotWD, err := os.Stat(cwd)
	if err != nil {
		t.Fatal(err)
	}
	if !os.SameFile(wantWD, gotWD) {
		t.Errorf("expected cwd %q, got %q", workDir, cwd)
	}
}

func TestSpawnWriteStdinStreamAndExit(t *testing.T) {
	h := startTestHarness(t, daemon.Config{CADir: t.TempDir()})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var spawnRes vmproto.SpawnResult
	if err := h.client.Call(ctx, vmproto.MethodSpawn, helperSpawnParams("echo-1", "echo-stdin"), &spawnRes); err != nil {
		t.Fatalf("spawn echo-stdin: %v", err)
	}
	if spawnRes.ProcessID != "echo-1" || spawnRes.PID <= 0 {
		t.Fatalf("unexpected spawn result: %+v", spawnRes)
	}

	// Write UTF-8 chunk followed by base64 chunk with EOF=true.
	var wr1 vmproto.WriteStdinResult
	if err := h.client.Call(ctx, vmproto.MethodWriteStdin, vmproto.WriteStdinParams{
		ProcessID: "echo-1",
		Data:      "hello ",
		Encoding:  "utf8",
	}, &wr1); err != nil {
		t.Fatalf("writeStdin utf8: %v", err)
	}
	if wr1.Written != len("hello ") {
		t.Fatalf("written1 = %d, want %d", wr1.Written, len("hello "))
	}

	var wr2 vmproto.WriteStdinResult
	if err := h.client.Call(ctx, vmproto.MethodWriteStdin, vmproto.WriteStdinParams{
		ProcessID: "echo-1",
		Data:      base64.StdEncoding.EncodeToString([]byte("cowork-guestd!")),
		Encoding:  "base64",
		EOF:       true,
	}, &wr2); err != nil {
		t.Fatalf("writeStdin base64+eof: %v", err)
	}
	if wr2.Written != len("cowork-guestd!") {
		t.Fatalf("written2 = %d, want %d", wr2.Written, len("cowork-guestd!"))
	}

	var stdoutBuf, stderrBuf strings.Builder
	var exitEv *vmproto.ExitEvent
	for exitEv == nil {
		select {
		case ev := <-h.events:
			switch ev.name {
			case vmproto.EventStdout:
				var out vmproto.OutputEvent
				if err := json.Unmarshal(ev.params, &out); err != nil {
					t.Fatalf("unmarshal stdout: %v", err)
				}
				if out.ProcessID == "echo-1" {
					stdoutBuf.WriteString(out.Data)
				}
			case vmproto.EventStderr:
				var out vmproto.OutputEvent
				if err := json.Unmarshal(ev.params, &out); err != nil {
					t.Fatalf("unmarshal stderr: %v", err)
				}
				if out.ProcessID == "echo-1" {
					stderrBuf.WriteString(out.Data)
				}
			case vmproto.EventExit:
				var ex vmproto.ExitEvent
				if err := json.Unmarshal(ev.params, &ex); err != nil {
					t.Fatalf("unmarshal exit: %v", err)
				}
				if ex.ProcessID == "echo-1" {
					exitEv = &ex
				}
			}
		case <-ctx.Done():
			t.Fatalf("timed out waiting for exit (stdout=%q stderr=%q)", stdoutBuf.String(), stderrBuf.String())
		}
	}

	if exitEv.ExitCode != 0 {
		t.Fatalf("exitCode = %d, want 0", exitEv.ExitCode)
	}
	if got := stdoutBuf.String(); got != "READY\nSTDIN:hello cowork-guestd!" {
		t.Fatalf("stdout = %q, want %q", got, "READY\nSTDIN:hello cowork-guestd!")
	}
	if got := stderrBuf.String(); got != "stderr-ready\nSTDERR_DONE\n" {
		t.Fatalf("stderr = %q, want %q", got, "stderr-ready\nSTDERR_DONE\n")
	}

	// Immediately after EventExit, isProcessRunning must report Running=false with ExitCode=0.
	var status vmproto.IsProcessRunningResult
	if err := h.client.Call(ctx, vmproto.MethodIsProcessRunning, vmproto.IsProcessRunningParams{
		ProcessID: "echo-1",
	}, &status); err != nil {
		t.Fatalf("isProcessRunning: %v", err)
	}
	if status.Running || status.ExitCode == nil || *status.ExitCode != 0 || status.PID != spawnRes.PID {
		t.Fatalf("unexpected status after exit: %+v", status)
	}

	// Verify structured errors on unknown process & invalid base64.
	var dummy any
	err := h.client.Call(ctx, vmproto.MethodWriteStdin, vmproto.WriteStdinParams{
		ProcessID: "missing-proc",
		Data:      "x",
	}, &dummy)
	var rpcErr *vmproto.RPCError
	if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodeProcessNotFound {
		t.Fatalf("writeStdin missing proc err = %v, want ErrCodeProcessNotFound", err)
	}

	err = h.client.Call(ctx, vmproto.MethodWriteStdin, vmproto.WriteStdinParams{
		ProcessID: "echo-1",
		Data:      "!!!not-base64!!!",
		Encoding:  "base64",
	}, &dummy)
	if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodeInvalidParams {
		t.Fatalf("writeStdin bad base64 err = %v, want ErrCodeInvalidParams", err)
	}

	// Verify auto-generated processId + non-zero exit code propagation.
	var autoRes vmproto.SpawnResult
	if err := h.client.Call(ctx, vmproto.MethodSpawn, helperSpawnParams("", "exit-code", "42"), &autoRes); err != nil {
		t.Fatalf("spawn exit-code 42: %v", err)
	}
	if autoRes.ProcessID == "" || autoRes.PID <= 0 {
		t.Fatalf("expected auto-generated ProcessID and valid PID, got %+v", autoRes)
	}
	var nonZeroExit *vmproto.ExitEvent
	for nonZeroExit == nil {
		select {
		case ev := <-h.events:
			if ev.name == vmproto.EventExit {
				var ex vmproto.ExitEvent
				_ = json.Unmarshal(ev.params, &ex)
				if ex.ProcessID == autoRes.ProcessID {
					nonZeroExit = &ex
				}
			}
		case <-ctx.Done():
			t.Fatal("timed out waiting for exit-code 42 event")
		}
	}
	if nonZeroExit.ExitCode != 42 {
		t.Fatalf("exitCode = %d, want 42", nonZeroExit.ExitCode)
	}
	var st42 vmproto.IsProcessRunningResult
	if err := h.client.Call(ctx, vmproto.MethodIsProcessRunning, vmproto.IsProcessRunningParams{
		ProcessID: autoRes.ProcessID,
	}, &st42); err != nil {
		t.Fatalf("isProcessRunning(42): %v", err)
	}
	if st42.Running || st42.ExitCode == nil || *st42.ExitCode != 42 {
		t.Fatalf("unexpected status for exit-code 42: %+v", st42)
	}
}

func TestIsProcessRunningAndKill(t *testing.T) {
	h := startTestHarness(t, daemon.Config{CADir: t.TempDir()})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var spawnRes vmproto.SpawnResult
	if err := h.client.Call(ctx, vmproto.MethodSpawn, helperSpawnParams("sleeper-1", "sleep"), &spawnRes); err != nil {
		t.Fatalf("spawn sleep: %v", err)
	}

	// Wait for STARTED marker to confirm child process is live.
	started := false
	for !started {
		select {
		case ev := <-h.events:
			if ev.name == vmproto.EventStdout {
				var out vmproto.OutputEvent
				_ = json.Unmarshal(ev.params, &out)
				if strings.Contains(out.Data, "STARTED") {
					started = true
				}
			}
		case <-ctx.Done():
			t.Fatal("timed out waiting for sleeper STARTED")
		}
	}

	var running vmproto.IsProcessRunningResult
	if err := h.client.Call(ctx, vmproto.MethodIsProcessRunning, vmproto.IsProcessRunningParams{
		ProcessID: "sleeper-1",
	}, &running); err != nil {
		t.Fatalf("isProcessRunning(live): %v", err)
	}
	if !running.Running || running.PID != spawnRes.PID || running.ExitCode != nil {
		t.Fatalf("expected live running process, got %+v", running)
	}

	// Kill the running process.
	var killRes vmproto.KillResult
	if err := h.client.Call(ctx, vmproto.MethodKill, vmproto.KillParams{
		ProcessID: "sleeper-1",
		Signal:    "SIGTERM",
	}, &killRes); err != nil {
		t.Fatalf("kill: %v", err)
	}
	if !killRes.Killed {
		t.Fatal("expected killRes.Killed = true")
	}

	// Wait for exit notification.
	exited := false
	for !exited {
		select {
		case ev := <-h.events:
			if ev.name == vmproto.EventExit {
				var ex vmproto.ExitEvent
				_ = json.Unmarshal(ev.params, &ex)
				if ex.ProcessID == "sleeper-1" {
					exited = true
				}
			}
		case <-ctx.Done():
			t.Fatal("timed out waiting for killed process exit event")
		}
	}

	var afterKill vmproto.IsProcessRunningResult
	if err := h.client.Call(ctx, vmproto.MethodIsProcessRunning, vmproto.IsProcessRunningParams{
		ProcessID: "sleeper-1",
	}, &afterKill); err != nil {
		t.Fatalf("isProcessRunning(after kill): %v", err)
	}
	if afterKill.Running || afterKill.ExitCode == nil {
		t.Fatalf("expected stopped process after kill, got %+v", afterKill)
	}

	// Killing an unknown process returns ErrCodeProcessNotFound.
	var dummy any
	err := h.client.Call(ctx, vmproto.MethodKill, vmproto.KillParams{ProcessID: "no-such-proc"}, &dummy)
	var rpcErr *vmproto.RPCError
	if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodeProcessNotFound {
		t.Fatalf("kill missing proc err = %v, want ErrCodeProcessNotFound", err)
	}
}

type spyMounter struct {
	mu       sync.Mutex
	mounted  []daemon.MountRequest
	unmounts []string
}

func (m *spyMounter) Mount(_ context.Context, req daemon.MountRequest) error {
	m.mu.Lock()
	m.mounted = append(m.mounted, req)
	m.mu.Unlock()
	return nil
}

func (m *spyMounter) Unmount(_ context.Context, shareName, _ string) error {
	m.mu.Lock()
	m.unmounts = append(m.unmounts, shareName)
	m.mu.Unlock()
	return nil
}

func TestHCSPlan9MountChanges(t *testing.T) {
	m := &spyMounter{}
	h := startTestHarness(t, daemon.Config{CADir: t.TempDir(), Mounter: m})
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	p := vmproto.MountPathParams{
		ShareName: "workspace", HostPath: `E:\workspace`, Mode: vmproto.MountModeRO, Plan9Port: 50002,
	}
	mount := func() {
		t.Helper()
		var res vmproto.MountPathResult
		if err := h.client.Call(ctx, vmproto.MethodMountPath, p, &res); err != nil {
			t.Fatal(err)
		}
	}
	mount()
	if len(m.mounted) != 1 || m.mounted[0].Plan9Port != p.Plan9Port {
		t.Fatalf("missing HCS port: %+v", m.mounted)
	}
	p.Mode = vmproto.MountModeRW
	mount()
	p.Mode = vmproto.MountModeRWD
	mount()
	if len(m.mounted) != 2 || len(m.unmounts) != 1 || m.mounted[1].Mode != vmproto.MountModeRW {
		t.Fatalf("expected remount only when leaving RO: %+v", m)
	}
	p.HostPath = `E:\other`
	mount()
	if len(m.mounted) != 3 || len(m.unmounts) != 2 || m.mounted[2].HostPath != p.HostPath {
		t.Fatalf("expected remount on backing path change: %+v", m)
	}
	p.ShareName = "foo,cache=loose"
	var res vmproto.MountPathResult
	if err := h.client.Call(ctx, vmproto.MethodMountPath, p, &res); err == nil {
		t.Fatal("unsafe 9p mount option accepted")
	}
}

func TestMountPathAndFSDeleteBlockedEventStreaming(t *testing.T) {
	mounter := &spyMounter{}
	h := startTestHarness(t, daemon.Config{
		CADir:     t.TempDir(),
		MountRoot: "/mnt",
		Mounter:   mounter,
	})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	// Mount workspace in rw (write-without-delete) mode.
	var mountRes vmproto.MountPathResult
	if err := h.client.Call(ctx, vmproto.MethodMountPath, vmproto.MountPathParams{
		SessionID: "sess-fs",
		ShareName: "workspace",
		HostPath:  `C:\Users\dev\workspace`,
		Mode:      vmproto.MountModeRW,
		HideGlobs: []string{"*.secret"},
	}, &mountRes); err != nil {
		t.Fatalf("mountPath(rw): %v", err)
	}
	if !mountRes.Mounted || mountRes.GuestPath != "/mnt/workspace" || mountRes.Mode != vmproto.MountModeRW {
		t.Fatalf("unexpected mountRes: %+v", mountRes)
	}

	eng, ok := h.daemon.SharePolicy("workspace")
	if !ok {
		t.Fatal("expected SharePolicy('workspace') to be registered")
	}
	if !eng.IsHidden("db.secret") || !eng.IsHidden(".env") {
		t.Fatal("expected both custom and default hidefs globs to be active")
	}

	// Trigger blocked delete operations on the share's PolicyEngine -> must stream
	// fs_delete_blocked notifications over TCP to the vmproto.Peer client!
	if err := eng.CheckUnlink("docs/important.md"); !errors.Is(err, fsguard.ErrDeleteBlocked) {
		t.Fatalf("CheckUnlink(rw) = %v, want ErrDeleteBlocked", err)
	}
	if err := eng.CheckRename("tmp.md", "docs/report.md", true); !errors.Is(err, fsguard.ErrDeleteBlocked) {
		t.Fatalf("CheckRename overwrite(rw) = %v, want ErrDeleteBlocked", err)
	}

	var gotEvents []vmproto.FSDeleteBlockedEvent
	for len(gotEvents) < 2 {
		select {
		case ev := <-h.events:
			if ev.name == vmproto.EventFSDeleteBlocked {
				var fsEv vmproto.FSDeleteBlockedEvent
				if err := json.Unmarshal(ev.params, &fsEv); err != nil {
					t.Fatalf("unmarshal fs_delete_blocked: %v", err)
				}
				gotEvents = append(gotEvents, fsEv)
			}
		case <-ctx.Done():
			t.Fatalf("timed out waiting for fs_delete_blocked events (got %d)", len(gotEvents))
		}
	}

	if gotEvents[0].SessionID != "sess-fs" || gotEvents[0].ShareName != "workspace" || gotEvents[0].Path != "docs/important.md" || gotEvents[0].Operation != "unlink" {
		t.Fatalf("unexpected first fs_delete_blocked event: %+v", gotEvents[0])
	}
	if gotEvents[1].Path != "docs/report.md" || gotEvents[1].Operation != "rename_overwrite" {
		t.Fatalf("unexpected second fs_delete_blocked event: %+v", gotEvents[1])
	}

	// Hot-switch rw -> rwd in place (should NOT re-invoke Mounter.Mount).
	if err := h.client.Call(ctx, vmproto.MethodMountPath, vmproto.MountPathParams{
		ShareName: "workspace",
		Mode:      vmproto.MountModeRWD,
	}, &mountRes); err != nil {
		t.Fatalf("mountPath(rwd): %v", err)
	}
	if !mountRes.Mounted || mountRes.Mode != vmproto.MountModeRWD {
		t.Fatalf("unexpected mountRes(rwd): %+v", mountRes)
	}
	if len(mounter.mounted) != 1 {
		t.Fatalf("Mounter.Mount called %d times, want 1 (in-place mode hot-switch)", len(mounter.mounted))
	}
	if err := eng.CheckUnlink("docs/important.md"); err != nil {
		t.Fatalf("CheckUnlink after hot-switch to rwd = %v, want nil", err)
	}

	// Switch to off -> unmounts cleanly.
	if err := h.client.Call(ctx, vmproto.MethodMountPath, vmproto.MountPathParams{
		ShareName: "workspace",
		Mode:      vmproto.MountModeOff,
	}, &mountRes); err != nil {
		t.Fatalf("mountPath(off): %v", err)
	}
	if mountRes.Mounted || mountRes.Mode != vmproto.MountModeOff {
		t.Fatalf("unexpected mountRes(off): %+v", mountRes)
	}
	if len(mounter.unmounts) != 1 || mounter.unmounts[0] != "workspace" {
		t.Fatalf("unmounts = %v, want [workspace]", mounter.unmounts)
	}
	if _, ok := h.daemon.SharePolicy("workspace"); ok {
		t.Fatal("expected SharePolicy('workspace') to be removed after mode=off")
	}

	// Invalid mode & bad shareName rejected with ErrCodeInvalidParams.
	var dummy any
	err := h.client.Call(ctx, vmproto.MethodMountPath, vmproto.MountPathParams{
		ShareName: "workspace",
		Mode:      vmproto.MountMode("admin"),
	}, &dummy)
	var rpcErr *vmproto.RPCError
	if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodeInvalidParams {
		t.Fatalf("invalid mode err = %v, want ErrCodeInvalidParams", err)
	}
}

type spyCAUpdater struct {
	mu    sync.Mutex
	calls []string
}

func (u *spyCAUpdater) Update(_ context.Context, caDir string) error {
	u.mu.Lock()
	u.calls = append(u.calls, caDir)
	u.mu.Unlock()
	return nil
}

func generateTestCertPEM(t *testing.T, cn string, serial int64) string {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("ecdsa.GenerateKey: %v", err)
	}
	tmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(serial),
		Subject:               pkix.Name{CommonName: cn},
		NotBefore:             time.Now().Add(-time.Hour),
		NotAfter:              time.Now().Add(24 * time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatalf("x509.CreateCertificate: %v", err)
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
}

func TestInstallCACertsValidationAndPersistence(t *testing.T) {
	caDir := filepath.Join(t.TempDir(), "ca-certs")
	updater := &spyCAUpdater{}

	h := startTestHarness(t, daemon.Config{
		CADir:         caDir,
		CACertUpdater: updater,
	})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	cert1 := generateTestCertPEM(t, "Navis Test Root CA 1", 1001)
	cert2 := generateTestCertPEM(t, "Navis Test Root CA 2", 1002)

	// Invalid PEM mixed with valid PEM must fail atomically before writing files.
	var res vmproto.InstallCACertsResult
	err := h.client.Call(ctx, vmproto.MethodInstallCACerts, vmproto.InstallCACertsParams{
		PEMCerts: []string{cert1, "-----BEGIN CERTIFICATE-----\nnot-valid-der\n-----END CERTIFICATE-----"},
	}, &res)
	var rpcErr *vmproto.RPCError
	if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodeInvalidParams {
		t.Fatalf("invalid PEM err = %v, want ErrCodeInvalidParams", err)
	}
	if _, statErr := os.Stat(caDir); !os.IsNotExist(statErr) {
		t.Fatalf("caDir should not be populated on atomic validation failure")
	}
	if len(updater.calls) != 0 {
		t.Fatalf("updater should not be called on invalid PEM, got %d calls", len(updater.calls))
	}

	// Non-CERTIFICATE PEM block rejected.
	nonCert := string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: []byte("dummy")}))
	err = h.client.Call(ctx, vmproto.MethodInstallCACerts, vmproto.InstallCACertsParams{
		PEMCerts: []string{nonCert},
	}, &res)
	if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodeInvalidParams {
		t.Fatalf("non-cert PEM err = %v, want ErrCodeInvalidParams", err)
	}

	// Valid PEMs (with duplicate) persist cleanly and trigger updater.
	if err := h.client.Call(ctx, vmproto.MethodInstallCACerts, vmproto.InstallCACertsParams{
		PEMCerts: []string{cert1, cert2, cert1},
	}, &res); err != nil {
		t.Fatalf("installCACerts(valid): %v", err)
	}
	if res.InstalledCount != 2 {
		t.Fatalf("InstalledCount = %d, want 2 (deduplicated)", res.InstalledCount)
	}
	if len(updater.calls) != 1 || updater.calls[0] != caDir {
		t.Fatalf("updater calls = %v, want [%s]", updater.calls, caDir)
	}

	entries, err := os.ReadDir(caDir)
	if err != nil {
		t.Fatalf("ReadDir(caDir): %v", err)
	}
	if len(entries) != 2 {
		t.Fatalf("persisted cert file count = %d, want 2", len(entries))
	}
	for _, e := range entries {
		raw, err := os.ReadFile(filepath.Join(caDir, e.Name()))
		if err != nil {
			t.Fatalf("read persisted cert %s: %v", e.Name(), err)
		}
		blk, _ := pem.Decode(raw)
		if blk == nil {
			t.Fatalf("persisted file %s is not valid PEM", e.Name())
		}
		if _, err := x509.ParseCertificate(blk.Bytes); err != nil {
			t.Fatalf("persisted file %s failed x509 parse: %v", e.Name(), err)
		}
	}
}

type fakeClockSetter struct {
	mu      sync.Mutex
	current time.Time
	setTo   []time.Time
	failErr error
}

func (f *fakeClockSetter) Now() time.Time {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.current
}

func (f *fakeClockSetter) SetTime(t time.Time) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.failErr != nil {
		return f.failErr
	}
	f.current = t
	f.setTo = append(f.setTo, t)
	return nil
}

func TestSyncTime(t *testing.T) {
	t0 := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	clock := &fakeClockSetter{current: t0}

	h := startTestHarness(t, daemon.Config{
		CADir:      t.TempDir(),
		Now:        clock.Now,
		TimeSetter: clock,
	})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	// Query-only (UnixNano == 0) returns current guest time without calling SetTime.
	var queryRes vmproto.SyncTimeResult
	if err := h.client.Call(ctx, vmproto.MethodSyncTime, vmproto.SyncTimeParams{}, &queryRes); err != nil {
		t.Fatalf("syncTime(query): %v", err)
	}
	if queryRes.Synced || queryRes.GuestUnixNano != t0.UnixNano() || queryRes.DriftMs != 0 {
		t.Fatalf("unexpected query syncTime result: %+v", queryRes)
	}

	// Sync forward by +3500ms.
	target := t0.Add(3500 * time.Millisecond)
	var syncRes vmproto.SyncTimeResult
	if err := h.client.Call(ctx, vmproto.MethodSyncTime, vmproto.SyncTimeParams{
		UnixNano: target.UnixNano(),
	}, &syncRes); err != nil {
		t.Fatalf("syncTime(+3500ms): %v", err)
	}
	if !syncRes.Synced || syncRes.DriftMs != 3500 || syncRes.GuestUnixNano != target.UnixNano() {
		t.Fatalf("unexpected syncTime result: %+v", syncRes)
	}
	if len(clock.setTo) != 1 || !clock.setTo[0].Equal(target) {
		t.Fatalf("TimeSetter received %v, want [%v]", clock.setTo, target)
	}

	// Negative timestamp rejected.
	var dummy any
	err := h.client.Call(ctx, vmproto.MethodSyncTime, vmproto.SyncTimeParams{UnixNano: -1}, &dummy)
	var rpcErr *vmproto.RPCError
	if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodeInvalidParams {
		t.Fatalf("negative unixNano err = %v, want ErrCodeInvalidParams", err)
	}

	// Setter error surfaces as ErrCodeInternalError.
	clock.mu.Lock()
	clock.failErr = errors.New("EPERM: CAP_SYS_TIME required")
	clock.mu.Unlock()
	err = h.client.Call(ctx, vmproto.MethodSyncTime, vmproto.SyncTimeParams{
		UnixNano: target.Add(time.Second).UnixNano(),
	}, &dummy)
	if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodeInternalError {
		t.Fatalf("setter error = %v, want ErrCodeInternalError", err)
	}
}

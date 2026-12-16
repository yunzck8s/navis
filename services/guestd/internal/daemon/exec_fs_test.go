package daemon_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/yunzck8s/navis/services/guestd/internal/daemon"
	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

func helperExecParams(cwd string, helperArgs ...string) vmproto.ExecParams {
	exe, err := os.Executable()
	if err != nil {
		panic(err)
	}
	args := append([]string{"-test.run=^TestHelperProcess$", "--"}, helperArgs...)
	return vmproto.ExecParams{
		Command: exe,
		Args:    args,
		Cwd:     cwd,
		Env: map[string]string{
			"GO_WANT_HELPER_PROCESS": "1",
		},
	}
}

func TestPathSecurityRejectsBackingDirsAndEscapes(t *testing.T) {
	base := t.TempDir()
	sessionsRoot := filepath.Join(base, "sessions")
	sessionDir := filepath.Join(sessionsRoot, "sess-1", "mnt", "workspace")
	outsideFile := filepath.Join(base, "outside-secret.txt")
	if err := os.MkdirAll(sessionDir, 0o755); err != nil {
		t.Fatalf("MkdirAll: %v", err)
	}
	if err := os.WriteFile(outsideFile, []byte("secret"), 0o600); err != nil {
		t.Fatalf("WriteFile outside: %v", err)
	}

	h := startTestHarness(t, daemon.Config{
		CADir:        t.TempDir(),
		SessionsRoot: sessionsRoot,
	})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	blockedPaths := []string{
		"/run/navis/9p",
		"/run/navis/9p/workspace/secret.txt",
		"/run/navis/9p/workspace",
		`\run\navis\9p\workspace\secret.txt`,
		"/mnt/host",
		"/mnt/host/workspace/secret.txt",
		"/sessions/../run/navis/9p/workspace/secret.txt",
		"/sessions/../../mnt/host/workspace/secret.txt",
		"/etc/passwd",
		"relative/file.txt",
		filepath.Join(sessionsRoot, "..", "outside-secret.txt"),
		filepath.Join(base, "sessions2", "file.txt"),
		outsideFile,
		filepath.Join(sessionDir, "bad\x00name.txt"),
	}

	for _, p := range blockedPaths {
		var readRes vmproto.FSReadResult
		err := h.client.Call(ctx, vmproto.MethodFSRead, vmproto.FSReadParams{Path: p}, &readRes)
		var rpcErr *vmproto.RPCError
		if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodePathBlocked {
			t.Errorf("fsRead(%q) err = %v, want ErrCodePathBlocked (%d)", p, err, vmproto.ErrCodePathBlocked)
		}

		var writeRes vmproto.FSWriteResult
		err = h.client.Call(ctx, vmproto.MethodFSWrite, vmproto.FSWriteParams{
			Path:    p,
			Content: "blocked",
		}, &writeRes)
		if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodePathBlocked {
			t.Errorf("fsWrite(%q) err = %v, want ErrCodePathBlocked (%d)", p, err, vmproto.ErrCodePathBlocked)
		}

		var execRes vmproto.ExecResult
		ep := helperExecParams(p, "env-cwd")
		err = h.client.Call(ctx, vmproto.MethodExec, ep, &execRes)
		if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodePathBlocked {
			t.Errorf("exec(cwd=%q) err = %v, want ErrCodePathBlocked (%d)", p, err, vmproto.ErrCodePathBlocked)
		}
	}

	// Also verify default POSIX "/sessions" config blocks /run/navis/9p, /mnt/host, and /etc/passwd.
	hDefault := startTestHarness(t, daemon.Config{CADir: t.TempDir()})
	for _, p := range []string{
		"/run/navis/9p/ws/a.txt",
		"/mnt/host/ws/a.txt",
		"/sessions/../run/navis/9p/ws/a.txt",
		"/etc/passwd",
	} {
		var dummy any
		err := hDefault.client.Call(ctx, vmproto.MethodFSRead, vmproto.FSReadParams{Path: p}, &dummy)
		var rpcErr *vmproto.RPCError
		if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodePathBlocked {
			t.Errorf("default sessionsRoot fsRead(%q) err = %v, want ErrCodePathBlocked", p, err)
		}
	}
}

func TestSymlinkEscapeBlocked(t *testing.T) {
	base := t.TempDir()
	sessionsRoot := filepath.Join(base, "sessions")
	sessionDir := filepath.Join(sessionsRoot, "s1", "mnt", "ws")
	outsideDir := filepath.Join(base, "outside")
	if err := os.MkdirAll(sessionDir, 0o755); err != nil {
		t.Fatalf("MkdirAll sessionDir: %v", err)
	}
	if err := os.MkdirAll(outsideDir, 0o755); err != nil {
		t.Fatalf("MkdirAll outsideDir: %v", err)
	}
	outsideFile := filepath.Join(outsideDir, "secret.txt")
	if err := os.WriteFile(outsideFile, []byte("top-secret"), 0o600); err != nil {
		t.Fatalf("WriteFile outsideFile: %v", err)
	}
	insideFile := filepath.Join(sessionDir, "real.txt")
	if err := os.WriteFile(insideFile, []byte("inside-ok"), 0o644); err != nil {
		t.Fatalf("WriteFile insideFile: %v", err)
	}

	escapeLink := filepath.Join(sessionDir, "escape.txt")
	if err := os.Symlink(outsideFile, escapeLink); err != nil {
		if runtime.GOOS == "windows" {
			t.Skipf("os.Symlink requires elevated privileges or Developer Mode on Windows: %v", err)
		}
		t.Fatalf("os.Symlink escapeLink: %v", err)
	}
	danglingEscape := filepath.Join(sessionDir, "dangling_escape.txt")
	if err := os.Symlink(filepath.Join(outsideDir, "new_outside.txt"), danglingEscape); err != nil {
		t.Fatalf("os.Symlink danglingEscape: %v", err)
	}
	plan9Link := filepath.Join(sessionDir, "plan9_link")
	if err := os.Symlink("/run/navis/9p/ws/secret", plan9Link); err != nil {
		t.Fatalf("os.Symlink plan9Link: %v", err)
	}
	escapeDirLink := filepath.Join(sessionDir, "escape_dir")
	if err := os.Symlink(outsideDir, escapeDirLink); err != nil {
		t.Fatalf("os.Symlink escapeDirLink: %v", err)
	}
	safeLink := filepath.Join(sessionDir, "safe_alias.txt")
	if err := os.Symlink("real.txt", safeLink); err != nil {
		t.Fatalf("os.Symlink safeLink: %v", err)
	}

	h := startTestHarness(t, daemon.Config{
		CADir:        t.TempDir(),
		SessionsRoot: sessionsRoot,
	})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var rpcErr *vmproto.RPCError
	for _, bad := range []string{escapeLink, danglingEscape, plan9Link, filepath.Join(escapeDirLink, "new.txt")} {
		var r vmproto.FSReadResult
		err := h.client.Call(ctx, vmproto.MethodFSRead, vmproto.FSReadParams{Path: bad}, &r)
		if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodePathBlocked {
			t.Errorf("fsRead symlink(%q) err = %v, want ErrCodePathBlocked", bad, err)
		}
		var w vmproto.FSWriteResult
		err = h.client.Call(ctx, vmproto.MethodFSWrite, vmproto.FSWriteParams{Path: bad, Content: "pwn"}, &w)
		if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodePathBlocked {
			t.Errorf("fsWrite symlink(%q) err = %v, want ErrCodePathBlocked", bad, err)
		}
	}

	// Ensure dangling escape write did NOT create the outside target file.
	if _, err := os.Stat(filepath.Join(outsideDir, "new_outside.txt")); !os.IsNotExist(err) {
		t.Fatalf("dangling symlink write must not create file outside sessionsRoot")
	}

	// Safe internal symlink inside sessionsRoot must still work.
	var okRead vmproto.FSReadResult
	if err := h.client.Call(ctx, vmproto.MethodFSRead, vmproto.FSReadParams{Path: safeLink}, &okRead); err != nil {
		t.Fatalf("fsRead safe internal symlink failed: %v", err)
	}
	if okRead.Content != "inside-ok" || okRead.Encoding != "utf8" {
		t.Fatalf("unexpected safe symlink read: %+v", okRead)
	}
}

func TestFSReadWriteAndPermissionMapping(t *testing.T) {
	sessionsRoot := filepath.Join(t.TempDir(), "sessions")
	wsDir := filepath.Join(sessionsRoot, "s1", "mnt", "ws")
	if err := os.MkdirAll(wsDir, 0o755); err != nil {
		t.Fatalf("MkdirAll: %v", err)
	}

	h := startTestHarness(t, daemon.Config{
		CADir:        t.TempDir(),
		SessionsRoot: sessionsRoot,
	})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	// 1. Write UTF-8 with CreateDirs=true.
	targetFile := filepath.Join(wsDir, "nested", "dir", "notes.txt")
	var wRes vmproto.FSWriteResult
	if err := h.client.Call(ctx, vmproto.MethodFSWrite, vmproto.FSWriteParams{
		SessionID:  "s1",
		Path:       targetFile,
		Content:    "hello-cowork-vm",
		CreateDirs: true,
	}, &wRes); err != nil {
		t.Fatalf("fsWrite utf8: %v", err)
	}
	if wRes.BytesWritten != len("hello-cowork-vm") {
		t.Fatalf("BytesWritten = %d, want %d", wRes.BytesWritten, len("hello-cowork-vm"))
	}

	// 2. Read full file, then read with offset + maxBytes truncation.
	var rRes vmproto.FSReadResult
	if err := h.client.Call(ctx, vmproto.MethodFSRead, vmproto.FSReadParams{
		Path: targetFile,
	}, &rRes); err != nil {
		t.Fatalf("fsRead full: %v", err)
	}
	if rRes.Content != "hello-cowork-vm" || rRes.Encoding != "utf8" || rRes.SizeBytes != 15 || rRes.Truncated || rRes.IsDir {
		t.Fatalf("unexpected fsRead full: %+v", rRes)
	}

	var rSlice vmproto.FSReadResult
	if err := h.client.Call(ctx, vmproto.MethodFSRead, vmproto.FSReadParams{
		Path:     targetFile,
		Offset:   6,
		MaxBytes: 6,
	}, &rSlice); err != nil {
		t.Fatalf("fsRead slice: %v", err)
	}
	if rSlice.Content != "cowork" || !rSlice.Truncated || rSlice.SizeBytes != 15 {
		t.Fatalf("unexpected fsRead slice: %+v", rSlice)
	}

	// 3. Read directory returns IsDir=true.
	var dirRes vmproto.FSReadResult
	if err := h.client.Call(ctx, vmproto.MethodFSRead, vmproto.FSReadParams{
		Path: filepath.Dir(targetFile),
	}, &dirRes); err != nil {
		t.Fatalf("fsRead dir: %v", err)
	}
	if !dirRes.IsDir {
		t.Fatalf("expected IsDir=true, got %+v", dirRes)
	}

	// 4. Write binary payload (base64 with NUL bytes) and verify read returns base64.
	binPayload := []byte{0x89, 'P', 'N', 'G', 0x00, 0x01, 0xff}
	binFile := filepath.Join(wsDir, "img.bin")
	if err := h.client.Call(ctx, vmproto.MethodFSWrite, vmproto.FSWriteParams{
		Path:     binFile,
		Content:  base64.StdEncoding.EncodeToString(binPayload),
		Encoding: "base64",
	}, &wRes); err != nil {
		t.Fatalf("fsWrite base64: %v", err)
	}
	var binRead vmproto.FSReadResult
	if err := h.client.Call(ctx, vmproto.MethodFSRead, vmproto.FSReadParams{Path: binFile}, &binRead); err != nil {
		t.Fatalf("fsRead binary: %v", err)
	}
	if binRead.Encoding != "base64" {
		t.Fatalf("binary read encoding = %q, want base64", binRead.Encoding)
	}
	decoded, err := base64.StdEncoding.DecodeString(binRead.Content)
	if err != nil || string(decoded) != string(binPayload) {
		t.Fatalf("binary round-trip mismatch: got %x want %x (err=%v)", decoded, binPayload, err)
	}

	// 5. AllowOverwrite=false rejects existing file.
	noOverwrite := false
	err = h.client.Call(ctx, vmproto.MethodFSWrite, vmproto.FSWriteParams{
		Path:           targetFile,
		Content:        "nope",
		AllowOverwrite: &noOverwrite,
	}, &wRes)
	var rpcErr *vmproto.RPCError
	if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodeInvalidParams {
		t.Fatalf("fsWrite AllowOverwrite=false err = %v, want ErrCodeInvalidParams", err)
	}

	// 6. Real OS permission error on existing read-only file maps to ErrCodeDeleteBlocked (EACCES).
	roFile := filepath.Join(wsDir, "protected.txt")
	if err := os.WriteFile(roFile, []byte("original"), 0o644); err != nil {
		t.Fatalf("WriteFile roFile: %v", err)
	}
	if err := os.Chmod(roFile, 0o444); err != nil {
		t.Fatalf("Chmod 0444: %v", err)
	}
	t.Cleanup(func() { _ = os.Chmod(roFile, 0o644) })

	if os.Geteuid() != 0 { // root ignores chmod 0444 on Unix
		err = h.client.Call(ctx, vmproto.MethodFSWrite, vmproto.FSWriteParams{
			Path:    roFile,
			Content: "overwrite-attempt",
		}, &wRes)
		if !errors.As(err, &rpcErr) || rpcErr.Code != vmproto.ErrCodeDeleteBlocked {
			t.Fatalf("fsWrite on chmod 0444 existing file err = %v, want ErrCodeDeleteBlocked (%d)", err, vmproto.ErrCodeDeleteBlocked)
		}
	}

	// 7. Direct verification of EROFS / EACCES syscall error mapping.
	erofsErr := daemon.MapFSError("fsWrite", fmt.Errorf("open /sessions/s1/mnt/ro/a.txt: %w", syscall.EROFS), true)
	if erofsErr.Code != vmproto.ErrCodeReadOnly {
		t.Fatalf("MapFSError(EROFS) code = %d, want ErrCodeReadOnly (%d)", erofsErr.Code, vmproto.ErrCodeReadOnly)
	}
	var errnoMeta map[string]string
	if err := json.Unmarshal(erofsErr.Data, &errnoMeta); err != nil || errnoMeta["errno"] != "EROFS" {
		t.Fatalf("MapFSError(EROFS) data = %s, want errno=EROFS", string(erofsErr.Data))
	}

	eaccesOverwrite := daemon.MapFSError("fsWrite", fmt.Errorf("open /sessions/s1/mnt/rw/a.txt: %w", syscall.EACCES), true)
	if eaccesOverwrite.Code != vmproto.ErrCodeDeleteBlocked {
		t.Fatalf("MapFSError(EACCES existing write) code = %d, want ErrCodeDeleteBlocked (%d)", eaccesOverwrite.Code, vmproto.ErrCodeDeleteBlocked)
	}
	if err := json.Unmarshal(eaccesOverwrite.Data, &errnoMeta); err != nil || errnoMeta["errno"] != "EACCES" {
		t.Fatalf("MapFSError(EACCES) data = %s, want errno=EACCES", string(eaccesOverwrite.Data))
	}

	eaccesRead := daemon.MapFSError("fsRead", fmt.Errorf("open /sessions/s1/mnt/off/a.txt: %w", syscall.EACCES), true)
	if eaccesRead.Code != vmproto.ErrCodePathBlocked {
		t.Fatalf("MapFSError(EACCES read) code = %d, want ErrCodePathBlocked (%d)", eaccesRead.Code, vmproto.ErrCodePathBlocked)
	}
}

func TestExecTimeoutTruncationAndStdin(t *testing.T) {
	sessionsRoot := filepath.Join(t.TempDir(), "sessions")
	wsDir := filepath.Join(sessionsRoot, "s1", "mnt", "ws")
	if err := os.MkdirAll(wsDir, 0o755); err != nil {
		t.Fatalf("MkdirAll: %v", err)
	}

	h := startTestHarness(t, daemon.Config{
		CADir:        t.TempDir(),
		SessionsRoot: sessionsRoot,
	})
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	// Refresh proxy so exec inherits HTTP_PROXY.
	var proxyRes vmproto.RefreshProxyResult
	if err := h.client.Call(ctx, vmproto.MethodRefreshProxy, vmproto.RefreshProxyParams{
		HTTPProxy: "http://192.168.127.254:8080",
	}, &proxyRes); err != nil {
		t.Fatalf("refreshProxy: %v", err)
	}

	// 1. Exec with stdin + env + proxy inheritance + cwd.
	ep := helperExecParams(wsDir, "echo-stdin")
	ep.Stdin = base64.StdEncoding.EncodeToString([]byte("exec-payload"))
	ep.StdinEncoding = "base64"
	var execRes vmproto.ExecResult
	if err := h.client.Call(ctx, vmproto.MethodExec, ep, &execRes); err != nil {
		t.Fatalf("exec echo-stdin: %v", err)
	}
	if execRes.ExitCode != 0 || execRes.TimedOut || execRes.Truncated {
		t.Fatalf("unexpected exec echo-stdin result: %+v", execRes)
	}
	if execRes.Stdout != "READY\nSTDIN:exec-payload" || execRes.Stderr != "stderr-ready\nSTDERR_DONE\n" {
		t.Fatalf("unexpected exec stdio: stdout=%q stderr=%q", execRes.Stdout, execRes.Stderr)
	}

	// Verify proxy env + cwd inside exec.
	envEp := helperExecParams(wsDir, "env-cwd")
	envEp.Env["NAVIS_TEST_VAR"] = "from-exec"
	if err := h.client.Call(ctx, vmproto.MethodExec, envEp, &execRes); err != nil {
		t.Fatalf("exec env-cwd: %v", err)
	}
	if !strings.Contains(execRes.Stdout, "HTTP=http://192.168.127.254:8080") || !strings.Contains(execRes.Stdout, "CUSTOM=from-exec") {
		t.Fatalf("expected proxy & custom env in exec stdout, got %q", execRes.Stdout)
	}

	// 2. Non-zero exit code propagation.
	exitEp := helperExecParams(wsDir, "exit-code", "17")
	if err := h.client.Call(ctx, vmproto.MethodExec, exitEp, &execRes); err != nil {
		t.Fatalf("exec exit-code: %v", err)
	}
	if execRes.ExitCode != 17 || execRes.TimedOut {
		t.Fatalf("exec exit-code = %+v, want exitCode=17 timedOut=false", execRes)
	}

	// 3. Output truncation bounded by maxOutputBytes.
	floodEp := helperExecParams(wsDir, "flood", "200")
	floodEp.MaxOutputBytes = 128
	if err := h.client.Call(ctx, vmproto.MethodExec, floodEp, &execRes); err != nil {
		t.Fatalf("exec flood: %v", err)
	}
	if !execRes.Truncated {
		t.Fatalf("expected Truncated=true, got %+v", execRes)
	}
	if len(execRes.Stdout)+len(execRes.Stderr) > 128 {
		t.Fatalf("captured output %d bytes exceeds maxOutputBytes=128", len(execRes.Stdout)+len(execRes.Stderr))
	}

	// 4. Timeout kills process promptly and marks TimedOut=true.
	sleepEp := helperExecParams(wsDir, "sleep")
	sleepEp.TimeoutMs = 200
	start := time.Now()
	if err := h.client.Call(ctx, vmproto.MethodExec, sleepEp, &execRes); err != nil {
		t.Fatalf("exec sleep timeout: %v", err)
	}
	elapsed := time.Since(start)
	if !execRes.TimedOut || execRes.ExitCode == 0 {
		t.Fatalf("expected TimedOut=true and non-zero exitCode, got %+v", execRes)
	}
	if elapsed > 5*time.Second {
		t.Fatalf("exec timeout took too long: %v", elapsed)
	}

	// Exec must NOT leak entries into daemon's long-lived procs table.
	var diag vmproto.DiagnosticsResult
	if err := h.client.Call(ctx, vmproto.MethodDiagnostics, nil, &diag); err != nil {
		t.Fatalf("diagnostics: %v", err)
	}
	if diag.ActiveProcesses != 0 {
		t.Fatalf("ActiveProcesses after exec = %d, want 0", diag.ActiveProcesses)
	}
}

func TestSpawnReapsExitedProcessFromMap(t *testing.T) {
	h := startTestHarness(t, daemon.Config{
		CADir:            t.TempDir(),
		ProcessReapDelay: 120 * time.Millisecond,
	})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	var spawnRes vmproto.SpawnResult
	if err := h.client.Call(ctx, vmproto.MethodSpawn, helperSpawnParams("reap-me", "exit-code", "0"), &spawnRes); err != nil {
		t.Fatalf("spawn reap-me: %v", err)
	}

	// Wait for exit event.
	exited := false
	for !exited {
		select {
		case ev := <-h.events:
			if ev.name == vmproto.EventExit {
				var ex vmproto.ExitEvent
				_ = json.Unmarshal(ev.params, &ex)
				if ex.ProcessID == "reap-me" {
					exited = true
				}
			}
		case <-ctx.Done():
			t.Fatal("timed out waiting for reap-me exit")
		}
	}

	// Immediately after exit, entry is still queryable.
	var st vmproto.IsProcessRunningResult
	if err := h.client.Call(ctx, vmproto.MethodIsProcessRunning, vmproto.IsProcessRunningParams{
		ProcessID: "reap-me",
	}, &st); err != nil {
		t.Fatalf("isProcessRunning(before reap): %v", err)
	}
	if st.Running || st.ExitCode == nil || *st.ExitCode != 0 {
		t.Fatalf("expected exit status before reap, got %+v", st)
	}

	// After ProcessReapDelay, process entry must be garbage-collected from d.procs.
	deadline := time.Now().Add(2 * time.Second)
	reaped := false
	for time.Now().Before(deadline) {
		var dummy any
		err := h.client.Call(ctx, vmproto.MethodKill, vmproto.KillParams{ProcessID: "reap-me"}, &dummy)
		var rpcErr *vmproto.RPCError
		if errors.As(err, &rpcErr) && rpcErr.Code == vmproto.ErrCodeProcessNotFound {
			reaped = true
			break
		}
		time.Sleep(30 * time.Millisecond)
	}
	if !reaped {
		t.Fatal("expected exited process to be reaped from daemon.procs after ProcessReapDelay")
	}
}

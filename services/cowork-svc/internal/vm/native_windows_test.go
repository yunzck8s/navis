//go:build windows

package vm_test

import (
	"context"
	"flag"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/yunzck8s/navis/services/cowork-svc/internal/vm"
	"github.com/yunzck8s/navis/services/pkg/vmproto"
)

var nativeBundle = flag.String("navis-native-bundle", "", "Dedicated Hyper-V test bundle including a disposable session disk")

func TestNativeHyperV(t *testing.T) {
	if *nativeBundle == "" {
		t.Skip("requires a dedicated bundle and HCS permissions")
	}
	if !filepath.IsAbs(*nativeBundle) {
		t.Fatal("absolute test bundle path required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	const id = "native-qa"
	m := vm.NewManager(vm.ManagerOptions{Config: vm.VMConfig{BundleDir: *nativeBundle, MemoryMB: 1024, CPUCount: 2}})
	start, err := m.StartVM(ctx, vmproto.StartVMParams{SessionID: id, WaitForGuest: true, TimeoutMs: 25000})
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("HCS start %+v", start)
	defer func() {
		stop, err := m.StopVM(context.Background(), vmproto.StopVMParams{})
		if err != nil || !stop.Stopped || m.IsRunning().Running || m.IsGuestConnected().Connected {
			t.Errorf("stop %+v %v", stop, err)
		} else {
			t.Log("HCS stopped")
		}
	}()
	if !start.Started || !start.GuestConnected {
		t.Fatal("guestd handshake failed")
	}
	exec := func(script string) string {
		r, err := m.Exec(ctx, vmproto.ExecParams{SessionID: id, Command: "/bin/sh", Args: []string{"-ec", script}, Cwd: "/sessions", TimeoutMs: 10000})
		if err != nil || r.ExitCode != 0 || r.TimedOut {
			t.Fatalf("exec %q: %+v %v", script, r, err)
		}
		return strings.TrimSpace(r.Stdout)
	}
	t.Log(exec("uname -sr; grep ' /sessions ext4 ' /proc/mounts; grep ' /mnt/navis-bin ext4 ' /proc/mounts"))
	const path = "/sessions/native-qa/hello.txt"
	const body = "navis-你好"
	w, err := m.FSWrite(ctx, vmproto.FSWriteParams{SessionID: id, Path: path, Content: body, CreateDirs: true})
	if err != nil || w.BytesWritten != len(body) {
		t.Fatalf("write %+v %v", w, err)
	}
	r, err := m.FSRead(ctx, vmproto.FSReadParams{SessionID: id, Path: path})
	if err != nil || r.Content != body || r.Truncated || exec("cat "+path) != body {
		t.Fatalf("read %+v %v", r, err)
	}
	t.Log("guestd UTF-8 read/write verified")
	exec("dd if=/dev/zero bs=1048576 count=8 2>/dev/null | tr '\\000' A > /sessions/native-qa/big.txt; printf Z >> /sessions/native-qa/big.txt")
	big, err := m.FSRead(ctx, vmproto.FSReadParams{SessionID: id, Path: "/sessions/native-qa/big.txt", MaxBytes: 8 << 20})
	if err != nil || !big.Truncated || len(big.Content) != 8<<20 || exec("tail -c 1 /sessions/native-qa/big.txt") != "Z" {
		t.Fatalf("truncation size=%d truncated=%v err=%v", len(big.Content), big.Truncated, err)
	}
	t.Log("8 MiB truncation and sentinel verified")
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "source.txt"), []byte("from-host"), 0600); err != nil {
		t.Fatal(err)
	}
	for _, mode := range []vmproto.MountMode{vmproto.MountModeRO, vmproto.MountModeRW, vmproto.MountModeOff} {
		mount, err := m.MountPath(ctx, vmproto.MountPathParams{SessionID: id, ShareName: "navisqa", HostPath: dir, GuestPath: "/mnt/navisqa", Mode: mode})
		if err != nil || mount.Mounted != (mode != vmproto.MountModeOff) {
			t.Fatalf("mount %s %+v %v", mode, mount, err)
		}
		switch mode {
		case vmproto.MountModeRO:
			if exec("cat /mnt/navisqa/source.txt; if touch /mnt/navisqa/no.txt; then exit 1; fi") != "from-host" {
				t.Fatal("host read mismatch")
			}
		case vmproto.MountModeRW:
			exec("printf from-guest > /mnt/navisqa/result.txt; sync")
			data, err := os.ReadFile(filepath.Join(dir, "result.txt"))
			if err != nil || string(data) != "from-guest" {
				t.Fatalf("host verification: %v", err)
			}
		case vmproto.MountModeOff:
			exec("test ! -e /mnt/navisqa/source.txt; sync")
		}
		t.Logf("Plan9 %s verified", mode)
	}
}
